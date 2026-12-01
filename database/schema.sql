
CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('student', 'admin')),
    email_verified INTEGER NOT NULL DEFAULT 0
        CHECK (email_verified IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE email_verifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE topics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    is_active INTEGER NOT NULL DEFAULT 0
        CHECK (is_active IN (0, 1)),
    debate_starts_at INTEGER,
    debate_ends_at INTEGER,
    CHECK (
        (debate_starts_at IS NULL AND debate_ends_at IS NULL)
        OR (
            debate_starts_at IS NOT NULL
            AND debate_ends_at IS NOT NULL
            AND debate_ends_at > debate_starts_at
        )
    )
);

CREATE TABLE debate_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    topic_id INTEGER NOT NULL REFERENCES topics(id),
    author_id INTEGER NOT NULL REFERENCES users(id),
    parent_id INTEGER,
    content TEXT NOT NULL,
    anonymous INTEGER NOT NULL DEFAULT 0
        CHECK (anonymous IN (0, 1)),
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    UNIQUE (id, topic_id),
    FOREIGN KEY (parent_id, topic_id)
        REFERENCES debate_messages(id, topic_id)
);

CREATE TABLE debate_likes (
    message_id INTEGER NOT NULL REFERENCES debate_messages(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (message_id, user_id)
);

CREATE TABLE proposals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    topic_id INTEGER NOT NULL REFERENCES topics(id),
    author_id INTEGER NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    anonymous INTEGER NOT NULL DEFAULT 0
        CHECK (anonymous IN (0, 1)),
    status TEXT NOT NULL DEFAULT 'support'
        CHECK (status IN (
            'support',
            'filtering',
            'voting',
            'confirmed',
            'cancelled',
            'rejected',
            'expired'
        )),
    support_threshold INTEGER NOT NULL DEFAULT 50
        CHECK (support_threshold > 0),
    current_version INTEGER NOT NULL DEFAULT 1
        CHECK (current_version > 0),
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
    support_deadline INTEGER NOT NULL,
    voting_started_at INTEGER,
    voting_deadline INTEGER,
    quorum INTEGER CHECK (quorum > 0),
    reviewed_by INTEGER REFERENCES users(id),
    reviewed_at INTEGER,
    rejection_reason TEXT,
    outcome_reason TEXT,
    closed_at INTEGER,
    CHECK (support_deadline > created_at),
    CHECK (
        (voting_started_at IS NULL AND voting_deadline IS NULL)
        OR (
            voting_started_at IS NOT NULL
            AND voting_deadline IS NOT NULL
            AND voting_deadline > voting_started_at
        )
    ),
    CHECK (
        status NOT IN ('voting', 'confirmed', 'cancelled')
        OR (voting_deadline IS NOT NULL AND quorum IS NOT NULL)
    ),
    CHECK (
        status != 'rejected'
        OR (
            rejection_reason IS NOT NULL
            AND length(trim(rejection_reason)) > 0
        )
    ),
    CHECK (
        status NOT IN ('confirmed', 'cancelled', 'rejected', 'expired')
        OR closed_at IS NOT NULL
    )
);

CREATE TABLE proposal_versions (
    proposal_id INTEGER NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
    version INTEGER NOT NULL CHECK (version > 0),
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    edited_by INTEGER NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (proposal_id, version)
);

CREATE TABLE proposal_comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    proposal_id INTEGER NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
    author_id INTEGER NOT NULL REFERENCES users(id),
    content TEXT NOT NULL,
    anonymous INTEGER NOT NULL DEFAULT 0
        CHECK (anonymous IN (0, 1)),
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE proposal_supports (
    proposal_id INTEGER NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    version INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (proposal_id, user_id),
    FOREIGN KEY (proposal_id, version)
        REFERENCES proposal_versions(proposal_id, version)
);

CREATE TABLE entities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    abbreviation TEXT NOT NULL UNIQUE,
    minimum_votes INTEGER NOT NULL CHECK (minimum_votes > 0)
);

CREATE TABLE proposal_entities (
    proposal_id INTEGER NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
    entity_id INTEGER NOT NULL REFERENCES entities(id),
    PRIMARY KEY (proposal_id, entity_id)
);

CREATE TABLE votes (
    proposal_id INTEGER NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    vote TEXT NOT NULL CHECK (vote IN ('yes', 'no')),
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (proposal_id, user_id)
);

CREATE TABLE notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    proposal_id INTEGER REFERENCES proposals(id) ON DELETE CASCADE,
    message TEXT NOT NULL,
    is_read INTEGER NOT NULL DEFAULT 0
        CHECK (is_read IN (0, 1)),
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX idx_debate_messages_topic
    ON debate_messages(topic_id, created_at);

CREATE INDEX idx_proposals_topic
    ON proposals(topic_id);

CREATE INDEX idx_proposals_author
    ON proposals(author_id);

CREATE INDEX idx_proposals_status
    ON proposals(status, created_at);

CREATE INDEX idx_proposals_support_deadline
    ON proposals(status, support_deadline);

CREATE INDEX idx_proposals_voting_deadline
    ON proposals(status, voting_deadline);

CREATE INDEX idx_proposals_closed
    ON proposals(closed_at);

CREATE INDEX idx_proposal_comments
    ON proposal_comments(proposal_id, created_at);

CREATE INDEX idx_supports_user
    ON proposal_supports(user_id);

CREATE INDEX idx_votes_user
    ON votes(user_id);

CREATE INDEX idx_notifications_user
    ON notifications(user_id, is_read);
