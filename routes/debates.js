const express = require("express");
const db = require("../database/database");

const router = express.Router();

router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
});

function getUser(req) {
    if (!req.session.userId) {
        return null;
    }

    return db.prepare(`
        SELECT id, name, role
        FROM users
        WHERE id = ?
        AND email_verified = 1
    `).get(req.session.userId) || null;
}

function requireStudent(req, res, next) {
    const user = getUser(req);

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

function getTopic(slug) {
    return db.prepare(`
        SELECT
            id,
            name,
            slug,
            is_active,
            debate_starts_at,
            debate_ends_at
        FROM topics
        WHERE slug = ?
    `).get(slug);
}

function getPhase(topic) {
    const now = Math.floor(Date.now() / 1000);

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

router.get("/:slug", (req, res) => {
    const topic = getTopic(req.params.slug);

    if (!topic) {
        return res.status(404).json({
            error: "Topic not found."
        });
    }

    const phase = getPhase(topic);

    if (phase === "locked") {
        return res.status(403).json({
            error: "This topic is currently locked."
        });
    }

    const user = getUser(req);

    const messages = db.prepare(`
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
    `).all(user ? user.id : null, topic.id);

    res.json({
        topic,
        phase,
        now: Math.floor(Date.now() / 1000),
        viewer: user ? {
            name: user.name,
            role: user.role
        } : null,
        messages
    });
});

router.post("/:slug/messages", requireStudent, (req, res) => {
    const topic = getTopic(req.params.slug);

    if (!topic) {
        return res.status(404).json({
            error: "Topic not found."
        });
    }

    if (getPhase(topic) !== "active") {
        return res.status(403).json({
            error: "This debate is no longer accepting messages."
        });
    }

    const {
        content,
        anonymous,
        parent_id = null
    } = req.body || {};

    if (
        typeof content !== "string" ||
        !content.trim() ||
        content.trim().length > 2000
    ) {
        return res.status(400).json({
            error: "Messages must contain between 1 and 2000 characters."
        });
    }

    if (typeof anonymous !== "boolean") {
        return res.status(400).json({
            error: "Invalid anonymity option."
        });
    }

    if (parent_id !== null) {
        if (
            !Number.isSafeInteger(parent_id) ||
            parent_id <= 0
        ) {
            return res.status(400).json({
                error: "Invalid reply."
            });
        }

        const parent = db.prepare(`
            SELECT id
            FROM debate_messages
            WHERE id = ?
            AND topic_id = ?
        `).get(parent_id, topic.id);

        if (!parent) {
            return res.status(404).json({
                error: "Original message not found."
            });
        }
    }

    const result = db.prepare(`
        INSERT INTO debate_messages (
            topic_id,
            author_id,
            parent_id,
            content,
            anonymous
        )
        VALUES (?, ?, ?, ?, ?)
    `).run(
        topic.id,
        req.user.id,
        parent_id,
        content.trim(),
        anonymous ? 1 : 0
    );

    res.status(201).json({
        message: "Message published successfully.",
        id: Number(result.lastInsertRowid)
    });
});

router.put(
    "/:slug/messages/:id/like",
    requireStudent,
    (req, res) => {
        const topic = getTopic(req.params.slug);

        if (!topic) {
            return res.status(404).json({
                error: "Topic not found."
            });
        }

        if (getPhase(topic) === "locked") {
            return res.status(403).json({
                error: "This topic is locked."
            });
        }

        const messageId = Number(req.params.id);
        const { liked } = req.body || {};

        if (
            !Number.isSafeInteger(messageId) ||
            messageId <= 0 ||
            typeof liked !== "boolean"
        ) {
            return res.status(400).json({
                error: "Invalid like request."
            });
        }

        const message = db.prepare(`
            SELECT id
            FROM debate_messages
            WHERE id = ?
            AND topic_id = ?
        `).get(messageId, topic.id);

        if (!message) {
            return res.status(404).json({
                error: "Message not found."
            });
        }

        if (liked) {
            db.prepare(`
                INSERT OR IGNORE INTO debate_likes (
                    message_id,
                    user_id
                )
                VALUES (?, ?)
            `).run(messageId, req.user.id);
        } else {
            db.prepare(`
                DELETE FROM debate_likes
                WHERE message_id = ?
                AND user_id = ?
            `).run(messageId, req.user.id);
        }

        const result = db.prepare(`
            SELECT COUNT(*) AS likes
            FROM debate_likes
            WHERE message_id = ?
        `).get(messageId);

        res.json({
            liked,
            likes: result.likes
        });
    }
);

module.exports = router;