const express = require("express");
const refreshLifecycle = require("../database/lifecycle_turso");

const router = express.Router();

const VOTING_DURATION = Number(
    process.env.PHASE_DURATION_SECONDS || 604800
);

if (
    !Number.isSafeInteger(VOTING_DURATION) ||
    VOTING_DURATION <= 0
) {
    throw new Error("Invalid phase duration.");
}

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

router.use(async (req, res, next) => {
    res.set("Cache-Control", "no-store");

    const db = req.app.locals.turso;

    if (!req.session.userId) {
        return res.status(401).json({
            error: "Please sign in first."
        });
    }

    const result = await db.execute({
        sql: `
            SELECT id, name, role
            FROM users
            WHERE id = ?
            AND email_verified = 1
        `,
        args: [req.session.userId]
    });

    const user = result.rows[0];

    if (!user) {
        return res.status(401).json({
            error: "Please sign in first."
        });
    }

    if (user.role !== "admin") {
        return res.status(403).json({
            error: "Only AAC administrators can access this area."
        });
    }

    req.user = user;
    next();
});

async function getProposal(db, id) {
    const result = await db.execute({
        sql: `
            SELECT
                p.id,
                p.title,
                p.description,
                p.status,
                p.anonymous,
                p.author_id,
                p.support_threshold,
                p.current_version,
                p.created_at,
                p.support_deadline,
                u.name AS author,
                t.name AS topic,
                t.slug AS topic_slug,
                (
                    SELECT COUNT(*)
                    FROM proposal_supports s
                    WHERE s.proposal_id = p.id
                ) AS supports
            FROM proposals p
            JOIN users u ON u.id = p.author_id
            JOIN topics t ON t.id = p.topic_id
            WHERE p.id = ?
        `,
        args: [id]
    });

    return result.rows[0] || null;
}

async function getEntities(db) {
    const result = await db.execute(`
        SELECT
            id,
            name,
            abbreviation,
            minimum_votes
        FROM entities
        ORDER BY abbreviation ASC
    `);

    return result.rows;
}

function validId(id) {
    return Number.isSafeInteger(id) && id > 0;
}

router.get("/proposals", async (req, res) => {
    const db = req.app.locals.turso;

    await refreshLifecycle(db);

    const result = await db.execute(`
        SELECT
            p.id,
            p.title,
            p.description,
            p.created_at,
            p.current_version,
            p.support_threshold,
            t.name AS topic,
            (
                SELECT COUNT(*)
                FROM proposal_supports s
                WHERE s.proposal_id = p.id
            ) AS supports
        FROM proposals p
        JOIN topics t ON t.id = p.topic_id
        WHERE p.status = 'filtering'
        ORDER BY p.created_at ASC, p.id ASC
    `);

    res.json({
        proposals: result.rows
    });
});

router.get("/entities", async (req, res) => {
    const db = req.app.locals.turso;

    const entities = await getEntities(db);

    res.json({
        entities
    });
});

router.get("/proposals/:id", async (req, res) => {
    const db = req.app.locals.turso;

    const id = Number(req.params.id);

    if (!validId(id)) {
        return res.status(400).json({
            error: "Invalid proposal."
        });
    }

    await refreshLifecycle(db);

    const proposal = await getProposal(db, id);

    if (!proposal) {
        return res.status(404).json({
            error: "Proposal not found."
        });
    }

    if (proposal.status !== "filtering") {
        return res.status(409).json({
            error: "This proposal is no longer awaiting approval."
        });
    }

    const entities = await getEntities(db);

    res.json({
        proposal,
        entities,
        votingDuration: VOTING_DURATION
    });
});

router.post(
    "/proposals/:id/approve",
    async (req, res) => {
        const db = req.app.locals.turso;

        const id = Number(req.params.id);
        const { entityIds } = req.body || {};

        if (
            !validId(id) ||
            !Array.isArray(entityIds) ||
            !entityIds.length ||
            entityIds.length > 100 ||
            !entityIds.every(validId)
        ) {
            return res.status(400).json({
                error: "Select at least one valid entity."
            });
        }

        const uniqueIds = [...new Set(entityIds)];

        if (uniqueIds.length !== entityIds.length) {
            return res.status(400).json({
                error: "The same entity cannot be selected twice."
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
                    id
                );

                if (!proposal) {
                    return {
                        status: 404,
                        error: "Proposal not found."
                    };
                }

                if (proposal.status !== "filtering") {
                    return {
                        status: 409,
                        error: "This proposal has already been processed or is not awaiting approval."
                    };
                }

                const availableEntities =
                    await getEntities(transaction);

                const selectedEntities =
                    uniqueIds.map(entityId => {
                        return availableEntities.find(
                            entity => entity.id === entityId
                        );
                    });

                if (selectedEntities.some(entity => !entity)) {
                    return {
                        status: 400,
                        error: "One or more entities are invalid."
                    };
                }

                const totalMinimumVotes =
                    selectedEntities.reduce(
                        (total, entity) => {
                            return total + entity.minimum_votes;
                        },
                        0
                    );

                const quorum = Math.ceil(
                    totalMinimumVotes /
                    selectedEntities.length
                );

                for (const entity of selectedEntities) {
                    await transaction.execute({
                        sql: `
                            INSERT INTO proposal_entities (
                                proposal_id,
                                entity_id
                            )
                            VALUES (?, ?)
                        `,
                        args: [
                            id,
                            entity.id
                        ]
                    });
                }

                const updateResult =
                    await transaction.execute({
                        sql: `
                            UPDATE proposals
                            SET
                                status = 'voting',
                                reviewed_by = ?,
                                reviewed_at = unixepoch(),
                                voting_started_at = unixepoch(),
                                voting_deadline = unixepoch() + ?,
                                quorum = ?
                            WHERE id = ?
                            AND status = 'filtering'
                            RETURNING
                                reviewed_at,
                                voting_deadline
                        `,
                        args: [
                            req.user.id,
                            VOTING_DURATION,
                            quorum,
                            id
                        ]
                    });

                const updatedProposal =
                    updateResult.rows[0];

                if (!updatedProposal) {
                    throw new Error(
                        "Proposal approval could not be completed."
                    );
                }

                const votingDeadline =
                    updatedProposal.voting_deadline;

                await transaction.execute({
                    sql: `
                        INSERT INTO notifications (
                            user_id,
                            proposal_id,
                            message,
                            created_at
                        )
                        VALUES (?, ?, ?, ?)
                    `,
                    args: [
                        proposal.author_id,
                        id,
                        `Your proposal "${proposal.title}" has been approved by AAC. The official voting phase has started.`,
                        updatedProposal.reviewed_at
                    ]
                });

                return {
                    status: 200,
                    message: "Proposal approved successfully.",
                    proposalId: id,
                    quorum,
                    votingDeadline,
                    entities: selectedEntities
                };
            }
        );

        if (result.error) {
            return res.status(result.status).json({
                error: result.error
            });
        }

        res.json({
            message: result.message,
            proposalId: result.proposalId,
            quorum: result.quorum,
            votingDeadline: result.votingDeadline,
            entities: result.entities
        });
    }
);

router.post(
    "/proposals/:id/reject",
    async (req, res) => {
        const db = req.app.locals.turso;

        const id = Number(req.params.id);
        const { reason } = req.body || {};

        if (!validId(id)) {
            return res.status(400).json({
                error: "Invalid proposal."
            });
        }

        if (
            typeof reason !== "string" ||
            !reason.trim() ||
            reason.trim().length > 3000
        ) {
            return res.status(400).json({
                error: "A rejection justification between 1 and 3000 characters is required."
            });
        }

        const cleanReason = reason.trim();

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
                    id
                );

                if (!proposal) {
                    return {
                        status: 404,
                        error: "Proposal not found."
                    };
                }

                if (proposal.status !== "filtering") {
                    return {
                        status: 409,
                        error: "This proposal has already been processed or is not awaiting approval."
                    };
                }

                const updateResult =
                    await transaction.execute({
                        sql: `
                            UPDATE proposals
                            SET
                                status = 'rejected',
                                reviewed_by = ?,
                                reviewed_at = unixepoch(),
                                rejection_reason = ?,
                                closed_at = unixepoch()
                            WHERE id = ?
                            AND status = 'filtering'
                            RETURNING reviewed_at
                        `,
                        args: [
                            req.user.id,
                            cleanReason,
                            id
                        ]
                    });

                const updatedProposal =
                    updateResult.rows[0];

                if (!updatedProposal) {
                    return {
                        status: 409,
                        error: "This proposal has already been processed or is not awaiting approval."
                    };
                }

                await transaction.execute({
                    sql: `
                        INSERT INTO notifications (
                            user_id,
                            proposal_id,
                            message,
                            created_at
                        )
                        VALUES (?, ?, ?, ?)
                    `,
                    args: [
                        proposal.author_id,
                        id,
                        `Your proposal "${proposal.title}" has been rejected by AAC. The justification is available on the proposal page.`,
                        updatedProposal.reviewed_at
                    ]
                });

                return {
                    status: 200,
                    message: "Proposal rejected successfully."
                };
            }
        );

        if (result.error) {
            return res.status(result.status).json({
                error: result.error
            });
        }

        res.json({
            message: result.message,
            proposalId: id
        });
    }
);

module.exports = router;