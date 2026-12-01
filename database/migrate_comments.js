const db = require("./database");

db.exec(`
    CREATE TABLE IF NOT EXISTS proposal_comment_likes (
        comment_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),

        PRIMARY KEY (comment_id, user_id),

        FOREIGN KEY (comment_id)
            REFERENCES proposal_comments(id)
            ON DELETE CASCADE,

        FOREIGN KEY (user_id)
            REFERENCES users(id)
            ON DELETE CASCADE
    );
`);