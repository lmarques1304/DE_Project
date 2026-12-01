const express = require("express");
const refreshLifecycle = require("../database/lifecycle_turso");

const router = express.Router();

router.get("/", async (req, res) => {
    res.set("Cache-Control", "no-store");

    const db = req.app.locals.turso;

    const now = await refreshLifecycle(db);

    let user = null;

    if (req.session.userId) {
        const userResult = await db.execute({
            sql: `
                SELECT id, name, role
                FROM users
                WHERE id = ?
                AND email_verified = 1
            `,
            args: [req.session.userId]
        });

        user = userResult.rows[0] || null;
    }

    const topicsResult = await db.execute(`
        SELECT
            id,
            name,
            slug,
            is_active,
            debate_starts_at,
            debate_ends_at
        FROM topics
        ORDER BY id ASC
    `);

    const userId = user ? user.id : null;

    const archiveDeadline = now - 14 * 24 * 60 * 60;

    const proposalsResult = await db.execute({
        sql: `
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
                    WHEN p.author_id = ? THEN 1
                    ELSE 0
                END AS is_author
            FROM proposals p
            JOIN topics t ON t.id = p.topic_id
            WHERE
                p.status IN ('support', 'voting')
                OR (
                    p.status = 'filtering'
                    AND p.author_id = ?
                )
                OR (
                    p.status IN (
                        'confirmed',
                        'cancelled',
                        'rejected',
                        'expired'
                    )
                    AND p.closed_at > ?
                )
            ORDER BY
                COALESCE(p.closed_at, p.created_at) DESC,
                p.id DESC
        `,
        args: [
            userId,
            userId,
            archiveDeadline
        ]
    });

    res.json({
        now,
        topics: topicsResult.rows,
        proposals: proposalsResult.rows,
        viewer: user ? {
            name: user.name,
            role: user.role
        } : null
    });
});

module.exports = router;