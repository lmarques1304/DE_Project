const express = require("express");
const db = require("../database/database");
const refreshLifecycle = require("../database/lifecycle");

const router = express.Router();

router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
});

function requireStudent(req, res, next) {
    const user = db.prepare(`
        SELECT id, name, role
        FROM users
        WHERE id = ?
        AND email_verified = 1
    `).get(req.session.userId || null);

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

router.get("/my-proposals", requireStudent, (req, res) => {
    const now = Math.floor(Date.now() / 1000);

    refreshLifecycle(now);

    const proposals = db.prepare(`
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
    `).all(req.user.id);

    res.json({
        proposals,
        now
    });
});

router.get("/notifications", requireStudent, (req, res) => {
    const notifications = db.prepare(`
        SELECT
            id,
            proposal_id,
            message,
            created_at
        FROM notifications
        WHERE user_id = ?
        AND is_read = 0
        ORDER BY created_at ASC, id ASC
    `).all(req.user.id);

    res.json({ notifications });
});

router.put(
    "/notifications/:id/read",
    requireStudent,
    (req, res) => {
        const result = db.prepare(`
            UPDATE notifications
            SET is_read = 1
            WHERE id = ?
            AND user_id = ?
        `).run(
            req.params.id,
            req.user.id
        );

        if (!result.changes) {
            return res.status(404).json({
                error: "Notification not found."
            });
        }

        res.json({
            message: "Notification marked as read."
        });
    }
);

router.get("/:id/versions", (req, res) => {
    const proposal = db.prepare(`
        SELECT id
        FROM proposals
        WHERE id = ?
    `).get(req.params.id);

    if (!proposal) {
        return res.status(404).json({
            error: "Proposal not found."
        });
    }

    const versions = db.prepare(`
        SELECT
            version,
            title,
            description,
            created_at
        FROM proposal_versions
        WHERE proposal_id = ?
        ORDER BY version DESC
    `).all(proposal.id);

    res.json({ versions });
});

router.patch("/:id", requireStudent, (req, res) => {
    const id = Number(req.params.id);

    const {
        title,
        description,
        anonymous,
        expectedVersion
    } = req.body || {};

    if (
        !Number.isSafeInteger(id) ||
        id <= 0 ||
        typeof title !== "string" ||
        typeof description !== "string" ||
        typeof anonymous !== "boolean" ||
        !Number.isSafeInteger(expectedVersion)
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

    const updateProposal = db.transaction(() => {
        const now = Math.floor(Date.now() / 1000);

        refreshLifecycle(now);

        const proposal = db.prepare(`
            SELECT *
            FROM proposals
            WHERE id = ?
        `).get(id);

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
            now >= proposal.support_deadline
        ) {
            return {
                status: 403,
                error: "This proposal can no longer be edited."
            };
        }

        if (proposal.current_version !== expectedVersion) {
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

        const nextVersion = proposal.current_version + 1;

        db.prepare(`
            UPDATE proposals
            SET
                title = ?,
                description = ?,
                anonymous = ?,
                current_version = ?,
                updated_at = ?
            WHERE id = ?
        `).run(
            cleanTitle,
            cleanDescription,
            anonymous ? 1 : 0,
            nextVersion,
            now,
            id
        );

        db.prepare(`
            INSERT INTO proposal_versions (
                proposal_id,
                version,
                title,
                description,
                edited_by,
                created_at
            )
            VALUES (?, ?, ?, ?, ?, ?)
        `).run(
            id,
            nextVersion,
            cleanTitle,
            cleanDescription,
            req.user.id,
            now
        );

        const message =
            `The proposal "${cleanTitle}" that you supported has been updated. Please review version ${nextVersion} and reconsider your support.`;

        db.prepare(`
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
        `).run(
            message,
            now,
            id
        );

        return {
            status: 200,
            version: nextVersion,
            message: "Proposal updated successfully."
        };
    });

    const result = updateProposal();

    if (result.error) {
        return res.status(result.status).json({
            error: result.error
        });
    }

    res.json({
        message: result.message,
        version: result.version
    });
});

module.exports = router;