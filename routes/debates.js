const express = require("express");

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
            error: "Only students can participate in debates."
        });
    }

    req.user = user;
    next();
}

async function getTopic(db, slug) {
    const result = await db.execute({
        sql: `
            SELECT
                id,
                name,
                slug,
                is_active,
                debate_starts_at,
                debate_ends_at
            FROM topics
            WHERE slug = ?
        `,
        args: [slug]
    });

    return result.rows[0] || null;
}

function getPhase(
    topic,
    now = Math.floor(Date.now() / 1000)
) {
    if (
        !topic.is_active ||
        topic.debate_starts_at === null ||
        topic.debate_ends_at === null ||
        now < topic.debate_starts_at
    ) {
        return "locked";
    }

    if (now >= topic.debate_ends_at) {
        return "finished";
    }

    return "active";
}

router.get("/:slug", async (req, res) => {
    const db = req.app.locals.turso;

    const topic = await getTopic(
        db,
        req.params.slug
    );

    if (!topic) {
        return res.status(404).json({
            error: "Topic not found."
        });
    }

    const now = Math.floor(Date.now() / 1000);
    const phase = getPhase(topic, now);

    if (phase === "locked") {
        return res.status(403).json({
            error: "This topic is currently locked."
        });
    }

    const user = await getUser(req);

    const messagesResult = await db.execute({
        sql: `
            SELECT
                m.id,
                m.content,
                m.parent_id,
                m.anonymous,
                m.created_at,
                CASE
                    WHEN m.anonymous = 1 THEN 'Anonymous'
                    ELSE u.name
                END AS author,
                (
                    SELECT COUNT(*)
                    FROM debate_likes l
                    WHERE l.message_id = m.id
                ) AS likes,
                EXISTS (
                    SELECT 1
                    FROM debate_likes l
                    WHERE l.message_id = m.id
                    AND l.user_id = ?
                ) AS liked
            FROM debate_messages m
            JOIN users u ON u.id = m.author_id
            WHERE m.topic_id = ?
            ORDER BY m.created_at ASC, m.id ASC
        `,
        args: [
            user ? user.id : null,
            topic.id
        ]
    });

    res.json({
        topic,
        phase,
        now,
        viewer: user ? {
            name: user.name,
            role: user.role
        } : null,
        messages: messagesResult.rows
    });
});

router.post(
    "/:slug/messages",
    requireStudent,
    async (req, res) => {
        const db = req.app.locals.turso;

        const {
            content,
            anonymous,
            parent_id = null
        } = req.body || {};

        const result = await withTransaction(
            db,
            async transaction => {
                const topic = await getTopic(
                    transaction,
                    req.params.slug
                );

                if (!topic) {
                    return {
                        status: 404,
                        body: {
                            error: "Topic not found."
                        }
                    };
                }

                if (getPhase(topic) !== "active") {
                    return {
                        status: 403,
                        body: {
                            error: "This debate is no longer accepting messages."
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
                            error: "Messages must contain between 1 and 2000 characters."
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

                if (parent_id !== null) {
                    if (
                        !Number.isSafeInteger(parent_id) ||
                        parent_id <= 0
                    ) {
                        return {
                            status: 400,
                            body: {
                                error: "Invalid reply."
                            }
                        };
                    }

                    const parentResult =
                        await transaction.execute({
                            sql: `
                                SELECT id
                                FROM debate_messages
                                WHERE id = ?
                                AND topic_id = ?
                            `,
                            args: [
                                parent_id,
                                topic.id
                            ]
                        });

                    if (!parentResult.rows[0]) {
                        return {
                            status: 404,
                            body: {
                                error: "Original message not found."
                            }
                        };
                    }
                }

                const insertResult =
                    await transaction.execute({
                        sql: `
                            INSERT INTO debate_messages (
                                topic_id,
                                author_id,
                                parent_id,
                                content,
                                anonymous
                            )
                            SELECT
                                id,
                                ?,
                                ?,
                                ?,
                                ?
                            FROM topics
                            WHERE id = ?
                            AND is_active = 1
                            AND debate_starts_at <= unixepoch()
                            AND debate_ends_at > unixepoch()
                            RETURNING id
                        `,
                        args: [
                            req.user.id,
                            parent_id,
                            content.trim(),
                            anonymous ? 1 : 0,
                            topic.id
                        ]
                    });

                if (insertResult.rows.length === 0) {
                    return {
                        status: 403,
                        body: {
                            error: "This debate is no longer accepting messages."
                        }
                    };
                }

                return {
                    status: 201,
                    body: {
                        message: "Message published successfully.",
                        id: Number(insertResult.rows[0].id)
                    }
                };
            }
        );

        return res.status(result.status).json(result.body);
    }
);

router.put(
    "/:slug/messages/:id/like",
    requireStudent,
    async (req, res) => {
        const db = req.app.locals.turso;

        const messageId = Number(req.params.id);
        const { liked } = req.body || {};

        const result = await withTransaction(
            db,
            async transaction => {
                const topic = await getTopic(
                    transaction,
                    req.params.slug
                );

                if (!topic) {
                    return {
                        status: 404,
                        body: {
                            error: "Topic not found."
                        }
                    };
                }

                if (getPhase(topic) === "locked") {
                    return {
                        status: 403,
                        body: {
                            error: "This topic is locked."
                        }
                    };
                }

                if (
                    !Number.isSafeInteger(messageId) ||
                    messageId <= 0 ||
                    typeof liked !== "boolean"
                ) {
                    return {
                        status: 400,
                        body: {
                            error: "Invalid like request."
                        }
                    };
                }

                const messageResult =
                    await transaction.execute({
                        sql: `
                            SELECT id
                            FROM debate_messages
                            WHERE id = ?
                            AND topic_id = ?
                        `,
                        args: [
                            messageId,
                            topic.id
                        ]
                    });

                if (!messageResult.rows[0]) {
                    return {
                        status: 404,
                        body: {
                            error: "Message not found."
                        }
                    };
                }

                if (liked) {
                    await transaction.execute({
                        sql: `
                            INSERT OR IGNORE INTO debate_likes (
                                message_id,
                                user_id
                            )
                            VALUES (?, ?)
                        `,
                        args: [
                            messageId,
                            req.user.id
                        ]
                    });
                } else {
                    await transaction.execute({
                        sql: `
                            DELETE FROM debate_likes
                            WHERE message_id = ?
                            AND user_id = ?
                        `,
                        args: [
                            messageId,
                            req.user.id
                        ]
                    });
                }

                const likesResult =
                    await transaction.execute({
                        sql: `
                            SELECT COUNT(*) AS likes
                            FROM debate_likes
                            WHERE message_id = ?
                        `,
                        args: [messageId]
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