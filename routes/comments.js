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

async function isProposalAuthor(db, proposalId, userId) {
    const result = await db.execute({
        sql: `
            SELECT id
            FROM proposals
            WHERE id = ?
            AND author_id = ?
        `,
        args: [
            proposalId,
            userId
        ]
    });

    return Boolean(result.rows[0]);
}

async function getProposal(db, id) {
    const result = await db.execute({
        sql: `
            SELECT
                p.id,
                p.title,
                p.status,
                p.support_deadline,
                t.name AS topic,
                t.slug AS topic_slug,
                CASE
                    WHEN p.anonymous = 1 THEN 'Anonymous'
                    ELSE u.name
                END AS author
            FROM proposals p
            JOIN topics t ON t.id = p.topic_id
            JOIN users u ON u.id = p.author_id
            WHERE p.id = ?
        `,
        args: [id]
    });

    return result.rows[0] || null;
}

function isSupportOpen(proposal) {
    const now = Math.floor(Date.now() / 1000);

    return (
        proposal.status === "support" &&
        proposal.support_deadline > now
    );
}

router.get("/:id", async (req, res) => {
    const db = req.app.locals.turso;

    await refreshLifecycle(db);

    const proposal = await getProposal(
        db,
        req.params.id
    );

    if (!proposal) {
        return res.status(404).json({
            error: "Proposal not found."
        });
    }

    const user = await getUser(req);

    const commentsResult = await db.execute({
        sql: `
            SELECT
                c.id,
                c.content,
                c.anonymous,
                c.created_at,
                CASE
                    WHEN c.anonymous = 1 THEN 'Anonymous'
                    ELSE u.name
                END AS author,
                (
                    SELECT COUNT(*)
                    FROM proposal_comment_likes l
                    WHERE l.comment_id = c.id
                ) AS likes,
                EXISTS (
                    SELECT 1
                    FROM proposal_comment_likes l
                    WHERE l.comment_id = c.id
                    AND l.user_id = ?
                ) AS liked
            FROM proposal_comments c
            JOIN users u ON u.id = c.author_id
            WHERE c.proposal_id = ?
            ORDER BY c.created_at ASC, c.id ASC
        `,
        args: [
            user ? user.id : null,
            proposal.id
        ]
    });

    res.json({
        proposal,
        viewer: user ? {
            name: user.name,
            role: user.role
        } : null,
        comments: commentsResult.rows
    });
});

router.post(
    "/:id",
    requireStudent,
    async (req, res) => {
        const db = req.app.locals.turso;

        const { content, anonymous } = req.body || {};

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
                    req.params.id
                );

                if (!proposal) {
                    return {
                        status: 404,
                        body: {
                            error: "Proposal not found."
                        }
                    };
                }

                const isAuthor = await isProposalAuthor(
                    transaction,
                    proposal.id,
                    req.user.id
                );

                if (isAuthor) {
                    return {
                        status: 403,
                        body: {
                            error: "Authors can only read comments on their own proposals."
                        }
                    };
                }

                if (!isSupportOpen(proposal)) {
                    return {
                        status: 403,
                        body: {
                            error: "This proposal is no longer accepting comments."
                        }
                    };
                }

                if (
                    typeof content !== "string" ||
                    !content.trim() ||
                    content.trim().length > 2000
                ) {
                    return {
                        status: 400,
                        body: {
                            error: "Comments must contain between 1 and 2000 characters."
                        }
                    };
                }

                if (typeof anonymous !== "boolean") {
                    return {
                        status: 400,
                        body: {
                            error: "Invalid anonymity option."
                        }
                    };
                }

                const insertResult =
                    await transaction.execute({
                        sql: `
                            INSERT INTO proposal_comments (
                                proposal_id,
                                author_id,
                                content,
                                anonymous
                            )
                            SELECT
                                id,
                                ?,
                                ?,
                                ?
                            FROM proposals
                            WHERE id = ?
                            AND status = 'support'
                            AND support_deadline > unixepoch()
                            RETURNING id
                        `,
                        args: [
                            req.user.id,
                            content.trim(),
                            anonymous ? 1 : 0,
                            proposal.id
                        ]
                    });

                if (insertResult.rows.length === 0) {
                    return {
                        status: 403,
                        body: {
                            error: "This proposal is no longer accepting comments."
                        }
                    };
                }

                return {
                    status: 201,
                    body: {
                        message: "Comment published successfully.",
                        id: Number(insertResult.rows[0].id)
                    }
                };
            }
        );

        return res.status(result.status).json(result.body);
    }
);

router.put(
    "/:id/:commentId/like",
    requireStudent,
    async (req, res) => {
        const db = req.app.locals.turso;

        const commentId = Number(req.params.commentId);
        const { liked } = req.body || {};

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
                    req.params.id
                );

                if (!proposal) {
                    return {
                        status: 404,
                        body: {
                            error: "Proposal not found."
                        }
                    };
                }

                const isAuthor = await isProposalAuthor(
                    transaction,
                    proposal.id,
                    req.user.id
                );

                if (isAuthor) {
                    return {
                        status: 403,
                        body: {
                            error: "Authors can only read comments on their own proposals."
                        }
                    };
                }

                if (!isSupportOpen(proposal)) {
                    return {
                        status: 403,
                        body: {
                            error: "Interactions are closed for this proposal."
                        }
                    };
                }

                if (
                    !Number.isSafeInteger(commentId) ||
                    commentId <= 0 ||
                    typeof liked !== "boolean"
                ) {
                    return {
                        status: 400,
                        body: {
                            error: "Invalid like request."
                        }
                    };
                }

                const commentResult =
                    await transaction.execute({
                        sql: `
                            SELECT id
                            FROM proposal_comments
                            WHERE id = ?
                            AND proposal_id = ?
                        `,
                        args: [
                            commentId,
                            proposal.id
                        ]
                    });

                if (!commentResult.rows[0]) {
                    return {
                        status: 404,
                        body: {
                            error: "Comment not found."
                        }
                    };
                }

                if (!isSupportOpen(proposal)) {
                    return {
                        status: 403,
                        body: {
                            error: "Interactions are closed for this proposal."
                        }
                    };
                }

                if (liked) {
                    await transaction.execute({
                        sql: `
                            INSERT OR IGNORE INTO proposal_comment_likes (
                                comment_id,
                                user_id
                            )
                            VALUES (?, ?)
                        `,
                        args: [
                            commentId,
                            req.user.id
                        ]
                    });
                } else {
                    await transaction.execute({
                        sql: `
                            DELETE FROM proposal_comment_likes
                            WHERE comment_id = ?
                            AND user_id = ?
                        `,
                        args: [
                            commentId,
                            req.user.id
                        ]
                    });
                }

                const likesResult =
                    await transaction.execute({
                        sql: `
                            SELECT COUNT(*) AS likes
                            FROM proposal_comment_likes
                            WHERE comment_id = ?
                        `,
                        args: [commentId]
                    });

                return {
                    status: 200,
                    body: {
                        liked,
                        likes: likesResult.rows[0].likes
                    }
                };
            }
        );

        return res.status(result.status).json(result.body);
    }
);

module.exports = router;