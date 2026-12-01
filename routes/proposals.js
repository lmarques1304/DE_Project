const express = require("express");
const db = require("../database/database");
const refreshLifecycle = require("../database/lifecycle");

const router = express.Router();

const SUPPORT_DURATION = Number(process.env.PHASE_DURATION_SECONDS || 604800);
const SUPPORT_THRESHOLD = Number(process.env.SUPPORT_THRESHOLD || 50);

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

function getProposal(id, userId = null) {
    return db.prepare(`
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
                WHEN p.author_id = @userId THEN 1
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
                AND s.user_id = @userId
            ) AS supported,
            (
                SELECT s.version
                FROM proposal_supports s
                WHERE s.proposal_id = p.id
                AND s.user_id = @userId
            ) AS supported_version
        FROM proposals p
        JOIN topics t ON t.id = p.topic_id
        JOIN users u ON u.id = p.author_id
        WHERE p.id = @id
    `).get({ id, userId });
}

function validId(id) {
    return Number.isSafeInteger(id) && id > 0;
}

router.get("/:id", (req, res) => {
    refreshLifecycle();

    const id = Number(req.params.id);

    if (!validId(id)) {
        return res.status(400).json({
            error: "Invalid proposal."
        });
    }

    const user = getUser(req);

    const proposal = getProposal(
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

router.post("/", requireStudent, (req, res) => {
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

    const selectedTopic = db.prepare(`
        SELECT
            id,
            is_active,
            debate_starts_at,
            debate_ends_at
        FROM topics
        WHERE slug = ?
    `).get(topic);

    if (!selectedTopic) {
        return res.status(404).json({
            error: "Topic not found."
        });
    }

    const now = Math.floor(Date.now() / 1000);

    if (
        !selectedTopic.is_active ||
        selectedTopic.debate_starts_at === null ||
        selectedTopic.debate_ends_at === null ||
        now < selectedTopic.debate_ends_at
    ) {
        return res.status(403).json({
            error: "Proposals can only be created after the debate has finished."
        });
    }

    const createProposal = db.transaction(() => {
        const result = db.prepare(`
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
        `).run(
            selectedTopic.id,
            req.user.id,
            cleanTitle,
            cleanDescription,
            anonymous ? 1 : 0,
            SUPPORT_THRESHOLD,
            now,
            now,
            now + SUPPORT_DURATION
        );

        const proposalId = Number(result.lastInsertRowid);

        db.prepare(`
            INSERT INTO proposal_versions (
                proposal_id,
                version,
                title,
                description,
                edited_by,
                created_at
            )
            VALUES (?, 1, ?, ?, ?, ?)
        `).run(
            proposalId,
            cleanTitle,
            cleanDescription,
            req.user.id,
            now
        );

        return proposalId;
    });

    const proposalId = createProposal();

    res.status(201).json({
        message: "Proposal created successfully.",
        proposal: getProposal(
            proposalId,
            req.user.id
        )
    });
});

router.put("/:id/support", requireStudent, (req, res) => {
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

    const updateSupport = db.transaction(() => {
        const now = Math.floor(Date.now() / 1000);

        refreshLifecycle(now);

        const proposal = getProposal(id, req.user.id);

        if (!proposal) {
            return {
                status: 404,
                error: "Proposal not found."
            };
        }

        if (
            proposal.status !== "support" ||
            now >= proposal.support_deadline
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
            db.prepare(`
                INSERT INTO proposal_supports (
                    proposal_id,
                    user_id,
                    version,
                    created_at
                )
                VALUES (?, ?, ?, ?)
                ON CONFLICT(proposal_id, user_id)
                DO UPDATE SET
                    version = excluded.version
            `).run(
                id,
                req.user.id,
                proposal.current_version,
                now
            );
        } else {
            db.prepare(`
                DELETE FROM proposal_supports
                WHERE proposal_id = ?
                AND user_id = ?
            `).run(id, req.user.id);
        }

        refreshLifecycle(now);

        return {
            status: 200,
            proposal: getProposal(id, req.user.id)
        };
    });

    const result = updateSupport();

    if (result.error) {
        return res.status(result.status).json({
            error: result.error
        });
    }

    res.json({
        message: supported
            ? "Proposal supported successfully."
            : "Support removed successfully.",
        proposal: result.proposal
    });
});

module.exports = router;