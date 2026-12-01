const express = require("express");
const refreshLifecycle = require("../database/lifecycle_turso");

const router = express.Router();

const SUPPORT_DURATION = Number(
    process.env.PHASE_DURATION_SECONDS || 604800
);

const SUPPORT_THRESHOLD = Number(
    process.env.SUPPORT_THRESHOLD || 50
);

if (!Number.isSafeInteger(SUPPORT_DURATION) || SUPPORT_DURATION < 1) {
    throw new Error("Invalid support duration.");
}

if (!Number.isSafeInteger(SUPPORT_THRESHOLD) || SUPPORT_THRESHOLD < 1) {
    throw new Error("Invalid support threshold.");
}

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
            error: "Only students can participate."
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
                p.created_at,
                p.updated_at,
                p.support_deadline,
                p.support_threshold,
                p.current_version,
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
                EXISTS (
                    SELECT 1
                    FROM proposal_supports s
                    WHERE s.proposal_id = p.id
                    AND s.user_id = ?
                ) AS supported,
                (
                    SELECT s.version
                    FROM proposal_supports s
                    WHERE s.proposal_id = p.id
                    AND s.user_id = ?
                ) AS supported_version
            FROM proposals p
            JOIN topics t ON t.id = p.topic_id
            JOIN users u ON u.id = p.author_id
            WHERE p.id = ?
        `,
        args: [
            userId,
            userId,
            userId,
            id
        ]
    });

    return result.rows[0] || null;
}

function validId(id) {
    return Number.isSafeInteger(id) && id > 0;
}

router.get("/:id", async (req, res) => {
    const db = req.app.locals.turso;

    const id = Number(req.params.id);

    if (!validId(id)) {
        return res.status(400).json({
            error: "Invalid proposal."
        });
    }

    await refreshLifecycle(db);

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

    res.json({
        proposal,
        viewer: user ? {
            name: user.name,
            role: user.role
        } : null,
        now: Math.floor(Date.now() / 1000)
    });
});

router.post("/", requireStudent, async (req, res) => {
    const db = req.app.locals.turso;

    const {
        topic,
        title,
        description,
        anonymous
    } = req.body || {};

    if (
        typeof topic !== "string" ||
        typeof title !== "string" ||
        typeof description !== "string" ||
        typeof anonymous !== "boolean"
    ) {
        return res.status(400).json({
            error: "All fields are required."
        });
    }

    const cleanTitle = title.trim();
    const cleanDescription = description.trim();

    if (
        cleanTitle.length < 5 ||
        cleanTitle.length > 120
    ) {
        return res.status(400).json({
            error: "The title must contain between 5 and 120 characters."
        });
    }

    if (
        cleanDescription.length < 20 ||
        cleanDescription.length > 3000
    ) {
        return res.status(400).json({
            error: "The description must contain between 20 and 3000 characters."
        });
    }

    const result = await withTransaction(
        db,
        async transaction => {
            const topicResult = await transaction.execute({
                sql: `
                    SELECT
                        id,
                        is_active,
                        debate_starts_at,
                        debate_ends_at
                    FROM topics
                    WHERE slug = ?
                `,
                args: [topic]
            });

            const selectedTopic = topicResult.rows[0];

            if (!selectedTopic) {
                return {
                    status: 404,
                    error: "Topic not found."
                };
            }

            const now = Math.floor(Date.now() / 1000);

            if (
                !selectedTopic.is_active ||
                selectedTopic.debate_starts_at === null ||
                selectedTopic.debate_ends_at === null ||
                now < selectedTopic.debate_ends_at
            ) {
                return {
                    status: 403,
                    error: "Proposals can only be created after the debate has finished."
                };
            }

            const insertResult = await transaction.execute({
                sql: `
                    INSERT INTO proposals (
                        topic_id,
                        author_id,
                        title,
                        description,
                        anonymous,
                        status,
                        support_threshold,
                        current_version,
                        created_at,
                        updated_at,
                        support_deadline
                    )
                    VALUES (
                        ?, ?, ?, ?, ?,
                        'support',
                        ?, 1, ?, ?, ?
                    )
                    RETURNING id
                `,
                args: [
                    selectedTopic.id,
                    req.user.id,
                    cleanTitle,
                    cleanDescription,
                    anonymous ? 1 : 0,
                    SUPPORT_THRESHOLD,
                    now,
                    now,
                    now + SUPPORT_DURATION
                ]
            });

            const proposalId = Number(
                insertResult.rows[0].id
            );

            await transaction.execute({
                sql: `
                    INSERT INTO proposal_versions (
                        proposal_id,
                        version,
                        title,
                        description,
                        edited_by,
                        created_at
                    )
                    VALUES (?, 1, ?, ?, ?, ?)
                `,
                args: [
                    proposalId,
                    cleanTitle,
                    cleanDescription,
                    req.user.id,
                    now
                ]
            });

            const proposal = await getProposal(
                transaction,
                proposalId,
                req.user.id
            );

            return {
                status: 201,
                proposal
            };
        }
    );

    if (result.error) {
        return res.status(result.status).json({
            error: result.error
        });
    }

    return res.status(201).json({
        message: "Proposal created successfully.",
        proposal: result.proposal
    });
});

router.put(
    "/:id/support",
    requireStudent,
    async (req, res) => {
        const db = req.app.locals.turso;

        const id = Number(req.params.id);
        const { supported } = req.body || {};

        if (
            !validId(id) ||
            typeof supported !== "boolean"
        ) {
            return res.status(400).json({
                error: "Invalid support request."
            });
        }

        const result = await withTransaction(
            db,
            async transaction => {
                const now = Math.floor(Date.now() / 1000);

                await refreshLifecycle(
                    db,
                    now,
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
                    proposal.status !== "support" ||
                    Math.floor(Date.now() / 1000) >=
                        proposal.support_deadline
                ) {
                    return {
                        status: 403,
                        error: "The support phase has ended."
                    };
                }

                if (proposal.is_author) {
                    return {
                        status: 403,
                        error: "You cannot support your own proposal."
                    };
                }

                if (supported) {
                    const supportResult =
                        await transaction.execute({
                            sql: `
                                INSERT INTO proposal_supports (
                                    proposal_id,
                                    user_id,
                                    version,
                                    created_at
                                )
                                SELECT
                                    p.id,
                                    ?,
                                    p.current_version,
                                    unixepoch()
                                FROM proposals p
                                WHERE p.id = ?
                                AND p.status = 'support'
                                AND p.support_deadline > unixepoch()
                                ON CONFLICT(proposal_id, user_id)
                                DO UPDATE SET
                                    version = excluded.version
                                RETURNING proposal_id
                            `,
                            args: [
                                req.user.id,
                                id
                            ]
                        });

                    if (supportResult.rows.length === 0) {
                        await refreshLifecycle(
                            db,
                            Math.floor(Date.now() / 1000),
                            transaction
                        );

                        return {
                            status: 403,
                            error: "The support phase has ended."
                        };
                    }
                } else {
                    const deleteResult =
                        await transaction.execute({
                            sql: `
                                DELETE FROM proposal_supports
                                WHERE proposal_id = ?
                                AND user_id = ?
                                AND EXISTS (
                                    SELECT 1
                                    FROM proposals p
                                    WHERE p.id = proposal_supports.proposal_id
                                    AND p.status = 'support'
                                    AND p.support_deadline > unixepoch()
                                )
                                RETURNING proposal_id
                            `,
                            args: [
                                id,
                                req.user.id
                            ]
                        });

                    if (deleteResult.rows.length === 0) {
                        const phaseResult =
                            await transaction.execute({
                                sql: `
                                    SELECT id
                                    FROM proposals
                                    WHERE id = ?
                                    AND status = 'support'
                                    AND support_deadline > unixepoch()
                                `,
                                args: [id]
                            });

                        if (!phaseResult.rows[0]) {
                            await refreshLifecycle(
                                db,
                                Math.floor(Date.now() / 1000),
                                transaction
                            );

                            return {
                                status: 403,
                                error: "The support phase has ended."
                            };
                        }
                    }
                }

                await refreshLifecycle(
                    db,
                    Math.floor(Date.now() / 1000),
                    transaction
                );

                const updatedProposal = await getProposal(
                    transaction,
                    id,
                    req.user.id
                );

                return {
                    status: 200,
                    proposal: updatedProposal
                };
            }
        );

        if (result.error) {
            return res.status(result.status).json({
                error: result.error
            });
        }

        return res.json({
            message: supported
                ? "Proposal supported successfully."
                : "Support removed successfully.",
            proposal: result.proposal
        });
    }
);

module.exports = router;