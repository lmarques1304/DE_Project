const express = require("express");
const db = require("../database/database");
const refreshLifecycle = require("../database/lifecycle");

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

router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");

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

    if (user.role !== "admin") {
        return res.status(403).json({
            error: "Only AAC administrators can access this area."
        });
    }

    req.user = user;
    next();
});

function getProposal(id) {
    return db.prepare(`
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
    `).get(id);
}

function getEntities() {
    return db.prepare(`
        SELECT
            id,
            name,
            abbreviation,
            minimum_votes
        FROM entities
        ORDER BY abbreviation ASC
    `).all();
}

function validId(id) {
    return Number.isSafeInteger(id) && id > 0;
}

router.get("/proposals", (req, res) => {
    refreshLifecycle();

    const proposals = db.prepare(`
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
    `).all();

    res.json({ proposals });
});

router.get("/entities", (req, res) => {
    res.json({
        entities: getEntities()
    });
});

router.get("/proposals/:id", (req, res) => {
    refreshLifecycle();

    const id = Number(req.params.id);

    if (!validId(id)) {
        return res.status(400).json({
            error: "Invalid proposal."
        });
    }

    const proposal = getProposal(id);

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

    res.json({
        proposal,
        entities: getEntities(),
        votingDuration: VOTING_DURATION
    });
});

router.post("/proposals/:id/approve", (req, res) => {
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

    const approveProposal = db.transaction(() => {
        const now = Math.floor(Date.now() / 1000);

        refreshLifecycle(now);

        const proposal = getProposal(id);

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

        const availableEntities = getEntities();

        const selectedEntities = uniqueIds.map(entityId => {
            return availableEntities.find(entity => {
                return entity.id === entityId;
            });
        });

        if (selectedEntities.some(entity => !entity)) {
            return {
                status: 400,
                error: "One or more entities are invalid."
            };
        }

        const totalMinimumVotes = selectedEntities.reduce(
            (total, entity) => {
                return total + entity.minimum_votes;
            },
            0
        );

        const quorum = Math.ceil(
            totalMinimumVotes / selectedEntities.length
        );

        const votingDeadline = now + VOTING_DURATION;

        const insertEntity = db.prepare(`
            INSERT INTO proposal_entities (
                proposal_id,
                entity_id
            )
            VALUES (?, ?)
        `);

        selectedEntities.forEach(entity => {
            insertEntity.run(id, entity.id);
        });

        db.prepare(`
            UPDATE proposals
            SET
                status = 'voting',
                reviewed_by = ?,
                reviewed_at = ?,
                voting_started_at = ?,
                voting_deadline = ?,
                quorum = ?
            WHERE id = ?
        `).run(
            req.user.id,
            now,
            now,
            votingDeadline,
            quorum,
            id
        );

        db.prepare(`
            INSERT INTO notifications (
                user_id,
                proposal_id,
                message,
                created_at
            )
            VALUES (?, ?, ?, ?)
        `).run(
            proposal.author_id,
            id,
            `Your proposal "${proposal.title}" has been approved by AAC. The official voting phase has started.`,
            now
        );

        return {
            status: 200,
            message: "Proposal approved successfully.",
            proposalId: id,
            quorum,
            votingDeadline,
            entities: selectedEntities
        };
    });

    const result = approveProposal();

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
});

router.post("/proposals/:id/reject", (req, res) => {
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

    const rejectProposal = db.transaction(() => {
        const now = Math.floor(Date.now() / 1000);

        refreshLifecycle(now);

        const proposal = getProposal(id);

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

        db.prepare(`
            UPDATE proposals
            SET
                status = 'rejected',
                reviewed_by = ?,
                reviewed_at = ?,
                rejection_reason = ?,
                closed_at = ?
            WHERE id = ?
        `).run(
            req.user.id,
            now,
            cleanReason,
            now,
            id
        );

        db.prepare(`
            INSERT INTO notifications (
                user_id,
                proposal_id,
                message,
                created_at
            )
            VALUES (?, ?, ?, ?)
        `).run(
            proposal.author_id,
            id,
            `Your proposal "${proposal.title}" has been rejected by AAC. The justification is available on the proposal page.`,
            now
        );

        return {
            status: 200,
            message: "Proposal rejected successfully."
        };
    });

    const result = rejectProposal();

    if (result.error) {
        return res.status(result.status).json({
            error: result.error
        });
    }

    res.json({
        message: result.message,
        proposalId: id
    });
});

module.exports = router;