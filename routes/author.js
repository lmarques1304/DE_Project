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

async function requireStudent(req, res, next) {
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

    if (user.role !== "student") {
        return res.status(403).json({
            error: "Only students can perform this action."
        });
    }

    req.user = user;
    next();
}

function validId(id) {
    return Number.isSafeInteger(id) && id > 0;
}

router.get(
    "/my-proposals",
    requireStudent,
    async (req, res) => {
        const db = req.app.locals.turso;

        const now = await refreshLifecycle(db);

        const result = await db.execute({
            sql: `
                SELECT
                    p.id,
                    p.title,
                    p.status,
                    p.current_version,
                    p.created_at,
                    p.updated_at,
                    p.support_deadline,
                    p.support_threshold,
                    p.voting_deadline,
                    p.quorum,
                    p.closed_at,
                    t.name AS topic,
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
                    ) AS votes_against
                FROM proposals p
                JOIN topics t ON t.id = p.topic_id
                WHERE p.author_id = ?
                ORDER BY p.created_at DESC, p.id DESC
            `,
            args: [req.user.id]
        });

        res.json({
            proposals: result.rows,
            now
        });
    }
);

router.get(
    "/notifications",
    requireStudent,
    async (req, res) => {
        const db = req.app.locals.turso;

        const result = await db.execute({
            sql: `
                SELECT
                    id,
                    proposal_id,
                    message,
                    created_at
                FROM notifications
                WHERE user_id = ?
                AND is_read = 0
                ORDER BY created_at ASC, id ASC
            `,
            args: [req.user.id]
        });

        res.json({
            notifications: result.rows
        });
    }
);

router.put(
    "/notifications/:id/read",
    requireStudent,
    async (req, res) => {
        const db = req.app.locals.turso;

        const id = Number(req.params.id);

        if (!validId(id)) {
            return res.status(400).json({
                error: "Invalid notification."
            });
        }

        const result = await db.execute({
            sql: `
                UPDATE notifications
                SET is_read = 1
                WHERE id = ?
                AND user_id = ?
            `,
            args: [
                id,
                req.user.id
            ]
        });

        if (!result.rowsAffected) {
            return res.status(404).json({
                error: "Notification not found."
            });
        }

        res.json({
            message: "Notification marked as read."
        });
    }
);

router.get("/:id/versions", async (req, res) => {
    const db = req.app.locals.turso;

    const id = Number(req.params.id);

    if (!validId(id)) {
        return res.status(400).json({
            error: "Invalid proposal."
        });
    }

    const proposalResult = await db.execute({
        sql: `
            SELECT id
            FROM proposals
            WHERE id = ?
        `,
        args: [id]
    });

    const proposal = proposalResult.rows[0];

    if (!proposal) {
        return res.status(404).json({
            error: "Proposal not found."
        });
    }

    const versionsResult = await db.execute({
        sql: `
            SELECT
                version,
                title,
                description,
                created_at
            FROM proposal_versions
            WHERE proposal_id = ?
            ORDER BY version DESC
        `,
        args: [proposal.id]
    });

    res.json({
        versions: versionsResult.rows
    });
});

router.patch(
    "/:id",
    requireStudent,
    async (req, res) => {
        const db = req.app.locals.turso;

        const id = Number(req.params.id);

        const {
            title,
            description,
            anonymous,
            expectedVersion
        } = req.body || {};

        if (
            !validId(id) ||
            typeof title !== "string" ||
            typeof description !== "string" ||
            typeof anonymous !== "boolean" ||
            !Number.isSafeInteger(expectedVersion) ||
            expectedVersion < 1
        ) {
            return res.status(400).json({
                error: "Invalid proposal data."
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
                const now = Math.floor(Date.now() / 1000);

                await refreshLifecycle(
                    db,
                    now,
                    transaction
                );

                const proposalResult =
                    await transaction.execute({
                        sql: `
                            SELECT *
                            FROM proposals
                            WHERE id = ?
                        `,
                        args: [id]
                    });

                const proposal = proposalResult.rows[0];

                if (!proposal) {
                    return {
                        status: 404,
                        error: "Proposal not found."
                    };
                }

                if (proposal.author_id !== req.user.id) {
                    return {
                        status: 403,
                        error: "You cannot edit another student's proposal."
                    };
                }

                if (
                    proposal.status !== "support" ||
                    Math.floor(Date.now() / 1000) >=
                        proposal.support_deadline
                ) {
                    return {
                        status: 403,
                        error: "This proposal can no longer be edited."
                    };
                }

                if (
                    proposal.current_version !==
                    expectedVersion
                ) {
                    return {
                        status: 409,
                        error: "The proposal has changed. Please reload the page."
                    };
                }

                if (
                    proposal.title === cleanTitle &&
                    proposal.description === cleanDescription &&
                    Boolean(proposal.anonymous) === anonymous
                ) {
                    return {
                        status: 200,
                        version: proposal.current_version,
                        message: "No changes were made."
                    };
                }

                const nextVersion =
                    proposal.current_version + 1;

                const updateResult =
                    await transaction.execute({
                        sql: `
                            UPDATE proposals
                            SET
                                title = ?,
                                description = ?,
                                anonymous = ?,
                                current_version = ?,
                                updated_at = unixepoch()
                            WHERE id = ?
                            AND author_id = ?
                            AND current_version = ?
                            AND status = 'support'
                            AND support_deadline > unixepoch()
                            RETURNING
                                current_version,
                                updated_at
                        `,
                        args: [
                            cleanTitle,
                            cleanDescription,
                            anonymous ? 1 : 0,
                            nextVersion,
                            id,
                            req.user.id,
                            expectedVersion
                        ]
                    });

                const updatedProposal =
                    updateResult.rows[0];

                if (!updatedProposal) {
                    await refreshLifecycle(
                        db,
                        Math.floor(Date.now() / 1000),
                        transaction
                    );

                    return {
                        status: 403,
                        error: "This proposal can no longer be edited."
                    };
                }

                const updatedAt =
                    updatedProposal.updated_at;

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
                        VALUES (?, ?, ?, ?, ?, ?)
                    `,
                    args: [
                        id,
                        nextVersion,
                        cleanTitle,
                        cleanDescription,
                        req.user.id,
                        updatedAt
                    ]
                });

                const message =
                    `The proposal "${cleanTitle}" that you supported has been updated. Please review version ${nextVersion} and reconsider your support.`;

                await transaction.execute({
                    sql: `
                        INSERT INTO notifications (
                            user_id,
                            proposal_id,
                            message,
                            created_at
                        )
                        SELECT
                            user_id,
                            proposal_id,
                            ?,
                            ?
                        FROM proposal_supports
                        WHERE proposal_id = ?
                    `,
                    args: [
                        message,
                        updatedAt,
                        id
                    ]
                });

                return {
                    status: 200,
                    version: nextVersion,
                    message: "Proposal updated successfully."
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
            version: result.version
        });
    }
);

module.exports = router;