const express = require("express");
const db = require("../database/database");
const refreshLifecycle = require("../database/lifecycle");

const router = express.Router();

router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
});

function validId(id) {
    return Number.isSafeInteger(id) && id > 0;
}

function getUser(req) {
    if (!req.session.userId) return null;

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
            error: "Only students can vote."
        });
    }

    req.user = user;
    next();
}

function getProposal(id, userId = null) {
    const proposal = db.prepare(`
        SELECT
            p.id,
            p.title,
            p.description,
            p.status,
            p.anonymous,
            p.current_version,
            p.support_threshold,
            p.support_deadline,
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
            ) AS votes_against,
            (
                SELECT v.vote
                FROM votes v
                WHERE v.proposal_id = p.id
                AND v.user_id = @userId
            ) AS user_vote
        FROM proposals p
        JOIN topics t ON t.id = p.topic_id
        JOIN users u ON u.id = p.author_id
        WHERE p.id = @id
    `).get({
        id,
        userId
    });

    if (!proposal) return null;

    proposal.entities = db.prepare(`
        SELECT
            e.id,
            e.name,
            e.abbreviation,
            e.minimum_votes
        FROM proposal_entities pe
        JOIN entities e ON e.id = pe.entity_id
        WHERE pe.proposal_id = ?
        ORDER BY e.abbreviation ASC
    `).all(id);

    proposal.total_votes =
        proposal.votes_in_favor +
        proposal.votes_against;

    proposal.quorum_reached =
        proposal.quorum !== null &&
        proposal.total_votes >= proposal.quorum;

    return proposal;
}

function createResponse(proposal, user, now) {
    return {
        proposal,
        viewer: user ? {
            name: user.name,
            role: user.role
        } : null,
        now
    };
}

router.get("/:id", (req, res) => {
    const id = Number(req.params.id);

    if (!validId(id)) {
        return res.status(400).json({
            error: "Invalid proposal."
        });
    }

    const now = Math.floor(Date.now() / 1000);

    refreshLifecycle(now);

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

    res.json(
        createResponse(proposal, user, now)
    );
});

router.post("/:id", requireStudent, (req, res) => {
    const id = Number(req.params.id);
    const { vote } = req.body || {};

    if (!validId(id)) {
        return res.status(400).json({
            error: "Invalid proposal."
        });
    }

    if (vote !== "yes" && vote !== "no") {
        return res.status(400).json({
            error: "Invalid vote."
        });
    }

    const registerVote = db.transaction(() => {
        const now = Math.floor(Date.now() / 1000);

        refreshLifecycle(now);

        const proposal = getProposal(
            id,
            req.user.id
        );

        if (!proposal) {
            return {
                status: 404,
                error: "Proposal not found."
            };
        }

        if (
            proposal.status !== "voting" ||
            now >= proposal.voting_deadline
        ) {
            return {
                status: 403,
                error: "The voting phase has ended."
            };
        }

        if (proposal.user_vote !== null) {
            return {
                status: 409,
                error: "You have already voted on this proposal."
            };
        }

        const result = db.prepare(`
            INSERT INTO votes (
                proposal_id,
                user_id,
                vote,
                created_at
            )
            VALUES (?, ?, ?, ?)
            ON CONFLICT(proposal_id, user_id)
            DO NOTHING
        `).run(
            id,
            req.user.id,
            vote,
            now
        );

        if (result.changes === 0) {
            return {
                status: 409,
                error: "You have already voted on this proposal."
            };
        }

        const updatedProposal = getProposal(
            id,
            req.user.id
        );

        return {
            status: 201,
            data: {
                message: "Vote registered successfully.",
                ...createResponse(
                    updatedProposal,
                    req.user,
                    now
                )
            }
        };
    });

    const result = registerVote();

    if (result.error) {
        return res.status(result.status).json({
            error: result.error
        });
    }

    res.status(result.status).json(result.data);
});

router.get("/:id/justification", (req, res) => {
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

    if (
        proposal.status !== "rejected" ||
        !proposal.rejection_reason
    ) {
        return res.status(404).json({
            error: "No rejection justification is available."
        });
    }

    const date = new Date(
        proposal.closed_at * 1000
    ).toLocaleString("en-GB", {
        timeZone: "Europe/Lisbon"
    });

    const document = [
        "UC CONNECT",
        "AAC - REJECTION JUSTIFICATION",
        "",
        `Proposal ID: ${proposal.id}`,
        `Title: ${proposal.title}`,
        `Topic: ${proposal.topic}`,
        `Author: ${proposal.author}`,
        `Decision date: ${date}`,
        "",
        "PROPOSAL DESCRIPTION",
        "",
        proposal.description,
        "",
        "REJECTION JUSTIFICATION",
        "",
        proposal.rejection_reason
    ].join("\n");

    res.attachment(
        `proposal-${id}-justification.txt`
    );

    res.type("text/plain");

    res.send(document);
});

module.exports = router;