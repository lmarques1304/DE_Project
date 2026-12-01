const pendingRefreshes = new WeakMap();

const checkLifecycle = `
    SELECT (
        EXISTS (
            SELECT 1
            FROM proposals p
            WHERE p.status = 'support'
            AND (
                p.support_deadline <= ?
                OR (
                    SELECT COUNT(*)
                    FROM proposal_supports s
                    WHERE s.proposal_id = p.id
                    AND s.created_at < p.support_deadline
                    AND s.created_at <= ?
                ) >= p.support_threshold
            )
        )
        OR EXISTS (
            SELECT 1
            FROM proposals p
            WHERE p.status = 'voting'
            AND p.voting_deadline <= ?
        )
    ) AS needs_update
`;

const moveToFiltering = `
    UPDATE proposals
    SET status = 'filtering',
        updated_at = ?
    WHERE status = 'support'
    AND (
        SELECT COUNT(*)
        FROM proposal_supports s
        WHERE s.proposal_id = proposals.id
        AND s.created_at < proposals.support_deadline
        AND s.created_at <= ?
    ) >= support_threshold
    RETURNING id, author_id, title, status, outcome_reason
`;

const expireProposals = `
    UPDATE proposals
    SET status = 'expired',
        closed_at = support_deadline,
        updated_at = ?,
        outcome_reason = 'The required support threshold was not reached.'
    WHERE status = 'support'
    AND support_deadline <= ?
    RETURNING id, author_id, title, status, outcome_reason
`;

const closeVoting = `
    WITH results AS (
        SELECT
            p.id,
            COUNT(v.proposal_id) AS total,
            COUNT(CASE WHEN v.vote = 'yes' THEN 1 END) AS yes_votes,
            COUNT(CASE WHEN v.vote = 'no' THEN 1 END) AS no_votes
        FROM proposals p
        LEFT JOIN votes v ON v.proposal_id = p.id
        WHERE p.status = 'voting'
        AND p.voting_deadline <= ?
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
        updated_at = ?
    FROM results r
    WHERE p.id = r.id
    RETURNING id, author_id, title, status, outcome_reason
`;

const insertNotification = `
    INSERT INTO notifications (
        user_id,
        proposal_id,
        message,
        created_at
    )
    VALUES (?, ?, ?, ?)
`;

async function needsLifecycleUpdate(db, now) {
    const result = await db.execute({
        sql: checkLifecycle,
        args: [
            now,
            now,
            now
        ]
    });

    return Boolean(
        result.rows[0]?.needs_update
    );
}

async function notifyAuthor(
    transaction,
    proposal,
    now
) {
    const messages = {
        filtering: `Your proposal "${proposal.title}" has reached the required support threshold and is awaiting AAC approval.`,
        expired: `Your proposal "${proposal.title}" has expired because it did not reach the required support threshold.`,
        confirmed: `Your proposal "${proposal.title}" has been confirmed by the community.`,
        cancelled: `Your proposal "${proposal.title}" has been cancelled. ${proposal.outcome_reason}`
    };

    const message = messages[proposal.status];

    if (message) {
        await transaction.execute({
            sql: insertNotification,
            args: [
                proposal.author_id,
                proposal.id,
                message,
                now
            ]
        });
    }
}

async function updateLifecycle(
    transaction,
    now
) {
    const filtering = await transaction.execute({
        sql: moveToFiltering,
        args: [now, now]
    });

    const expired = await transaction.execute({
        sql: expireProposals,
        args: [now, now]
    });

    const voting = await transaction.execute({
        sql: closeVoting,
        args: [now, now]
    });

    const changed = [
        ...filtering.rows,
        ...expired.rows,
        ...voting.rows
    ];

    for (const proposal of changed) {
        await notifyAuthor(
            transaction,
            proposal,
            now
        );
    }
}

async function refreshOutsideTransaction(
    client,
    now
) {
    const needsUpdate =
        await needsLifecycleUpdate(
            client,
            now
        );

    if (!needsUpdate) {
        return now;
    }

    const transaction =
        await client.transaction("write");

    try {
        await updateLifecycle(
            transaction,
            now
        );

        await transaction.commit();

        return now;
    } catch (error) {
        try {
            await transaction.rollback();
        } catch {}

        throw error;
    } finally {
        transaction.close();
    }
}

async function refreshLifecycle(
    client,
    now = Math.floor(Date.now() / 1000),
    existingTransaction = null
) {
    if (existingTransaction) {
        const needsUpdate =
            await needsLifecycleUpdate(
                existingTransaction,
                now
            );

        if (needsUpdate) {
            await updateLifecycle(
                existingTransaction,
                now
            );
        }

        return now;
    }

    while (pendingRefreshes.has(client)) {
        const pending =
            pendingRefreshes.get(client);

        if (pending.now === now) {
            return pending.promise;
        }

        await pending.promise;
    }

    const promise =
        refreshOutsideTransaction(
            client,
            now
        );

    pendingRefreshes.set(client, {
        now,
        promise
    });

    try {
        return await promise;
    } finally {
        pendingRefreshes.delete(client);
    }
}

module.exports = refreshLifecycle;