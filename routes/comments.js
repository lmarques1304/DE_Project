const express = require("express");
const db = require("../database/database");
const refreshLifecycle = require("../database/lifecycle");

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
            error: "Only students can participate."
        });
    }

    req.user = user;
    next();
}

function isProposalAuthor(proposalId, userId) {
    const proposal = db.prepare(`
        SELECT id
        FROM proposals
        WHERE id = ?
        AND author_id = ?
    `).get(proposalId, userId);

    return Boolean(proposal);
}

function getProposal(id) {
    return db.prepare(`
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
    `).get(id);
}

router.get("/:id", (req, res) => {
    refreshLifecycle();

    const proposal = getProposal(req.params.id);

    if (!proposal) {
        return res.status(404).json({
            error: "Proposal not found."
        });
    }

    const user = getUser(req);

    const comments = db.prepare(`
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
    `).all(
        user ? user.id : null,
        proposal.id
    );

    res.json({
        proposal,
        viewer: user ? {
            name: user.name,
            role: user.role
        } : null,
        comments
    });
});

router.post("/:id", requireStudent, (req, res) => {
    refreshLifecycle();

    const proposal = getProposal(req.params.id);

    if (!proposal) {
        return res.status(404).json({
            error: "Proposal not found."
        });
    }

    if (isProposalAuthor(proposal.id, req.user.id)) {
        return res.status(403).json({
            error: "Authors can only read comments on their own proposals."
        });
    }

    if (proposal.status !== "support") {
        return res.status(403).json({
            error: "This proposal is no longer accepting comments."
        });
    }

    const { content, anonymous } = req.body || {};

    if (
        typeof content !== "string" ||
        !content.trim() ||
        content.trim().length > 2000
    ) {
        return res.status(400).json({
            error: "Comments must contain between 1 and 2000 characters."
        });
    }

    if (typeof anonymous !== "boolean") {
        return res.status(400).json({
            error: "Invalid anonymity option."
        });
    }

    const result = db.prepare(`
        INSERT INTO proposal_comments (
            proposal_id,
            author_id,
            content,
            anonymous
        )
        VALUES (?, ?, ?, ?)
    `).run(
        proposal.id,
        req.user.id,
        content.trim(),
        anonymous ? 1 : 0
    );

    res.status(201).json({
        message: "Comment published successfully.",
        id: Number(result.lastInsertRowid)
    });
});

router.put(
    "/:id/:commentId/like",
    requireStudent,
    (req, res) => {
        refreshLifecycle();

        const proposal = getProposal(req.params.id);

        if (!proposal) {
            return res.status(404).json({
                error: "Proposal not found."
            });
        }

        if (isProposalAuthor(proposal.id, req.user.id)) {
            return res.status(403).json({
                error: "Authors can only read comments on their own proposals."
            });
        }

        if (proposal.status !== "support") {
            return res.status(403).json({
                error: "Interactions are closed for this proposal."
            });
        }

        const commentId = Number(req.params.commentId);
        const { liked } = req.body || {};

        if (
            !Number.isSafeInteger(commentId) ||
            commentId <= 0 ||
            typeof liked !== "boolean"
        ) {
            return res.status(400).json({
                error: "Invalid like request."
            });
        }

        const comment = db.prepare(`
            SELECT id
            FROM proposal_comments
            WHERE id = ?
            AND proposal_id = ?
        `).get(commentId, proposal.id);

        if (!comment) {
            return res.status(404).json({
                error: "Comment not found."
            });
        }

        if (liked) {
            db.prepare(`
                INSERT OR IGNORE INTO proposal_comment_likes (
                    comment_id,
                    user_id
                )
                VALUES (?, ?)
            `).run(commentId, req.user.id);
        } else {
            db.prepare(`
                DELETE FROM proposal_comment_likes
                WHERE comment_id = ?
                AND user_id = ?
            `).run(commentId, req.user.id);
        }

        const result = db.prepare(`
            SELECT COUNT(*) AS likes
            FROM proposal_comment_likes
            WHERE comment_id = ?
        `).get(commentId);

        res.json({
            liked,
            likes: result.likes
        });
    }
);

module.exports = router;