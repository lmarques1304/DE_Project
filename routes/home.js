const express = require("express");
const db = require("../database/database");
const refreshLifecycle = require("../database/lifecycle");

const router = express.Router();

router.get("/", (req, res) => {
    res.set("Cache-Control", "no-store");

    const now = refreshLifecycle();

    const user = db.prepare(`
        SELECT id, name, role
        FROM users
        WHERE id = ?
        AND email_verified = 1
    `).get(req.session.userId || null);

    const topics = db.prepare(`
        SELECT
            id,
            name,
            slug,
            is_active,
            debate_starts_at,
            debate_ends_at
        FROM topics
        ORDER BY id ASC
    `).all();

    const proposals = db.prepare(`
        SELECT
            p.id,
            p.title,
            p.description,
            p.status,
            p.support_deadline,
            p.voting_deadline,
            p.closed_at,
            p.current_version,
            t.name AS topic,
            t.slug AS topic_slug,
            CASE
                WHEN p.author_id = @userId THEN 1
                ELSE 0
            END AS is_author
        FROM proposals p
        JOIN topics t ON t.id = p.topic_id
        WHERE
            p.status IN ('support', 'voting')
            OR (
                p.status = 'filtering'
                AND p.author_id = @userId
            )
            OR (
                p.status IN (
                    'confirmed',
                    'cancelled',
                    'rejected',
                    'expired'
                )
                AND p.closed_at > @archiveDeadline
            )
        ORDER BY
            COALESCE(p.closed_at, p.created_at) DESC,
            p.id DESC
    `).all({
        userId: user ? user.id : null,
        archiveDeadline: now - 14 * 24 * 60 * 60
    });

    res.json({
        now,
        topics,
        proposals,
        viewer: user ? {
            name: user.name,
            role: user.role
        } : null
    });
});

module.exports = router;