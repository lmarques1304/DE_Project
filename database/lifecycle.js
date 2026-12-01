const db = require("./database");

const moveToFiltering = db.prepare(`
    UPDATE proposals
    SET status = 'filtering',
        updated_at = @now
    WHERE status = 'support'
    AND (
        SELECT COUNT(*)
        FROM proposal_supports s
        WHERE s.proposal_id = proposals.id
        AND s.created_at < proposals.support_deadline
        AND s.created_at <= @now
    ) >= support_threshold
    RETURNING id, author_id, title, status, outcome_reason
`);

const expireProposals = db.prepare(`
    UPDATE proposals
    SET status = 'expired',
        closed_at = support_deadline,
        updated_at = @now,
        outcome_reason = 'The required support threshold was not reached.'
    WHERE status = 'support'
    AND support_deadline <= @now
    RETURNING id, author_id, title, status, outcome_reason
`);

const closeVoting = db.prepare(`
    WITH results AS (
        SELECT
            p.id,
            COUNT(v.proposal_id) AS total,
            COUNT(CASE WHEN v.vote = 'yes' THEN 1 END) AS yes_votes,
            COUNT(CASE WHEN v.vote = 'no' THEN 1 END) AS no_votes
        FROM proposals p
        LEFT JOIN votes v ON v.proposal_id = p.id
        WHERE p.status = 'voting'
        AND p.voting_deadline <= @now
        GROUP BY p.id
    )
    UPDATE proposals AS p
    SET status = CASE
            WHEN r.total >= p.quorum
            AND r.yes_votes > r.no_votes
            THEN 'confirmed'
            ELSE 'cancelled'
        END,
        outcome_reason = CASE
            WHEN r.total < p.quorum
            THEN 'The minimum voting quorum was not reached.'
            WHEN r.yes_votes = r.no_votes
            THEN 'The vote ended in a tie.'
            WHEN r.yes_votes < r.no_votes
            THEN 'The majority voted against the proposal.'
            ELSE 'The proposal was approved by the community.'
        END,
        closed_at = p.voting_deadline,
        updated_at = @now
    FROM results r
    WHERE p.id = r.id
    RETURNING id, author_id, title, status, outcome_reason
`);

const insertNotification = db.prepare(`
    INSERT INTO notifications (
        user_id,
        proposal_id,
        message,
        created_at
    )
    VALUES (?, ?, ?, ?)
`);

function notifyAuthor(proposal, now) {
    const messages = {
        filtering: `Your proposal "${proposal.title}" has reached the required support threshold and is awaiting AAC approval.`,
        expired: `Your proposal "${proposal.title}" has expired because it did not reach the required support threshold.`,
        confirmed: `Your proposal "${proposal.title}" has been confirmed by the community.`,
        cancelled: `Your proposal "${proposal.title}" has been cancelled. ${proposal.outcome_reason}`
    };

    const message = messages[proposal.status];

    if (message) {
        insertNotification.run(
            proposal.author_id,
            proposal.id,
            message,
            now
        );
    }
}

const updateLifecycle = db.transaction(now => {
    const changed = [
        ...moveToFiltering.all({ now }),
        ...expireProposals.all({ now }),
        ...closeVoting.all({ now })
    ];

    changed.forEach(proposal => {
        notifyAuthor(proposal, now);
    });
});

function refreshLifecycle(now = Math.floor(Date.now() / 1000)) {
    updateLifecycle(now);
    return now;
}

module.exports = refreshLifecycle;