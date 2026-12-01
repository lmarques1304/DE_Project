const express = require("express");
const refreshLifecycle = require("../database/lifecycle_turso");

const router = express.Router();

router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
});

async function withTransaction(db, callback) {
    const transaction = await db.transaction("write");

    try {
        const result = await callback(transaction);

        await transaction.commit();

        return result;
    } catch (error) {
        try {
            await transaction.rollback();
        } catch {}

        throw error;
    } finally {
        transaction.close();
    }
}

function validId(id) {
    return Number.isSafeInteger(id) && id > 0;
}

async function getUser(req) {
    if (!req.session.userId) {
        return null;
    }

    const db = req.app.locals.turso;

    const result = await db.execute({
        sql: `
            SELECT id, name, role
            FROM users
            WHERE id = ?
            AND email_verified = 1
        `,
        args: [req.session.userId]
    });

    return result.rows[0] || null;
}

async function requireStudent(req, res, next) {
    const user = await getUser(req);

    if (!user) {
        return res.status(401).json({
            error: "Please sign in first."
        });
    }

    if (user.role !== "student") {
        return res.status(403).json({
            error: "Only students can vote."
        });
    }

    req.user = user;
    next();
}

async function getProposal(db, id, userId = null) {
    const result = await db.execute({
        sql: `
            SELECT
                p.id,
                p.title,
                p.description,
                p.status,
                p.anonymous,
                p.current_version,
                p.support_threshold,
                p.support_deadline,
                p.voting_started_at,
                p.voting_deadline,
                p.quorum,
                p.rejection_reason,
                p.outcome_reason,
                p.closed_at,
                t.name AS topic,
                t.slug AS topic_slug,
                CASE
                    WHEN p.anonymous = 1 THEN 'Anonymous'
                    ELSE u.name
                END AS author,
                CASE
                    WHEN p.author_id = ? THEN 1
                    ELSE 0
                END AS is_author,
                (
                    SELECT COUNT(*)
                    FROM proposal_supports s
                    WHERE s.proposal_id = p.id
                ) AS supports,
                (
                    SELECT COUNT(*)
                    FROM votes v
                    WHERE v.proposal_id = p.id
                    AND v.vote = 'yes'
                ) AS votes_in_favor,
                (
                    SELECT COUNT(*)
                    FROM votes v
                    WHERE v.proposal_id = p.id
                    AND v.vote = 'no'
                ) AS votes_against,
                (
                    SELECT v.vote
                    FROM votes v
                    WHERE v.proposal_id = p.id
                    AND v.user_id = ?
                ) AS user_vote
            FROM proposals p
            JOIN topics t ON t.id = p.topic_id
            JOIN users u ON u.id = p.author_id
            WHERE p.id = ?
        `,
        args: [
            userId,
            userId,
            id
        ]
    });

    if (!result.rows[0]) {
        return null;
    }

    const proposal = {
        ...result.rows[0]
    };

    const entitiesResult = await db.execute({
        sql: `
            SELECT
                e.id,
                e.name,
                e.abbreviation,
                e.minimum_votes
            FROM proposal_entities pe
            JOIN entities e ON e.id = pe.entity_id
            WHERE pe.proposal_id = ?
            ORDER BY e.abbreviation ASC
        `,
        args: [id]
    });

    proposal.entities = entitiesResult.rows;

    proposal.total_votes =
        proposal.votes_in_favor +
        proposal.votes_against;

    proposal.quorum_reached =
        proposal.quorum !== null &&
        proposal.total_votes >= proposal.quorum;

    return proposal;
}

function createResponse(proposal, user, now) {
    return {
        proposal,
        viewer: user ? {
            name: user.name,
            role: user.role
        } : null,
        now
    };
}

router.get("/:id", async (req, res) => {
    const db = req.app.locals.turso;

    const id = Number(req.params.id);

    if (!validId(id)) {
        return res.status(400).json({
            error: "Invalid proposal."
        });
    }

    const now = await refreshLifecycle(db);

    const user = await getUser(req);

    const proposal = await getProposal(
        db,
        id,
        user ? user.id : null
    );

    if (!proposal) {
        return res.status(404).json({
            error: "Proposal not found."
        });
    }

    res.json(
        createResponse(proposal, user, now)
    );
});

router.post(
    "/:id",
    requireStudent,
    async (req, res) => {
        const db = req.app.locals.turso;

        const id = Number(req.params.id);
        const { vote } = req.body || {};

        if (!validId(id)) {
            return res.status(400).json({
                error: "Invalid proposal."
            });
        }

        if (vote !== "yes" && vote !== "no") {
            return res.status(400).json({
                error: "Invalid vote."
            });
        }

        const result = await withTransaction(
            db,
            async transaction => {
                await refreshLifecycle(
                    db,
                    Math.floor(Date.now() / 1000),
                    transaction
                );

                const proposal = await getProposal(
                    transaction,
                    id,
                    req.user.id
                );

                if (!proposal) {
                    return {
                        status: 404,
                        error: "Proposal not found."
                    };
                }

                if (
                    proposal.status !== "voting" ||
                    Math.floor(Date.now() / 1000) >=
                        proposal.voting_deadline
                ) {
                    return {
                        status: 403,
                        error: "The voting phase has ended."
                    };
                }

                if (proposal.user_vote !== null) {
                    return {
                        status: 409,
                        error: "You have already voted on this proposal."
                    };
                }

                const voteResult =
                    await transaction.execute({
                        sql: `
                            INSERT INTO votes (
                                proposal_id,
                                user_id,
                                vote,
                                created_at
                            )
                            SELECT
                                p.id,
                                ?,
                                ?,
                                unixepoch()
                            FROM proposals p
                            WHERE p.id = ?
                            AND p.status = 'voting'
                            AND p.voting_deadline > unixepoch()
                            ON CONFLICT(proposal_id, user_id)
                            DO NOTHING
                            RETURNING proposal_id
                        `,
                        args: [
                            req.user.id,
                            vote,
                            id
                        ]
                    });

                if (voteResult.rows.length === 0) {
                    await refreshLifecycle(
                        db,
                        Math.floor(Date.now() / 1000),
                        transaction
                    );

                    const currentProposal =
                        await getProposal(
                            transaction,
                            id,
                            req.user.id
                        );

                    if (
                        !currentProposal ||
                        currentProposal.status !== "voting" ||
                        Math.floor(Date.now() / 1000) >=
                            currentProposal.voting_deadline
                    ) {
                        return {
                            status: 403,
                            error: "The voting phase has ended."
                        };
                    }

                    return {
                        status: 409,
                        error: "You have already voted on this proposal."
                    };
                }

                const now = Math.floor(Date.now() / 1000);

                await refreshLifecycle(
                    db,
                    now,
                    transaction
                );

                const updatedProposal = await getProposal(
                    transaction,
                    id,
                    req.user.id
                );

                return {
                    status: 201,
                    data: {
                        message: "Vote registered successfully.",
                        ...createResponse(
                            updatedProposal,
                            req.user,
                            now
                        )
                    }
                };
            }
        );

        if (result.error) {
            return res.status(result.status).json({
                error: result.error
            });
        }

        res.status(result.status).json(result.data);
    }
);

router.get("/:id/justification", async (req, res) => {
    const db = req.app.locals.turso;

    const id = Number(req.params.id);

    if (!validId(id)) {
        return res.status(400).json({
            error: "Invalid proposal."
        });
    }

    const proposal = await getProposal(db, id);

    if (!proposal) {
        return res.status(404).json({
            error: "Proposal not found."
        });
    }

    if (
        proposal.status !== "rejected" ||
        !proposal.rejection_reason
    ) {
        return res.status(404).json({
            error: "No rejection justification is available."
        });
    }

    const date = new Date(
        proposal.closed_at * 1000
    ).toLocaleString("en-GB", {
        timeZone: "Europe/Lisbon"
    });

    const document = [
        "UC CONNECT",
        "AAC - REJECTION JUSTIFICATION",
        "",
        `Proposal ID: ${proposal.id}`,
        `Title: ${proposal.title}`,
        `Topic: ${proposal.topic}`,
        `Author: ${proposal.author}`,
        `Decision date: ${date}`,
        "",
        "PROPOSAL DESCRIPTION",
        "",
        proposal.description,
        "",
        "REJECTION JUSTIFICATION",
        "",
        proposal.rejection_reason
    ].join("\n");

    res.attachment(
        `proposal-${id}-justification.txt`
    );

    res.type("text/plain");

    res.send(document);
});

module.exports = router;