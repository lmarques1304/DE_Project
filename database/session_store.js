const session = require("express-session");
const crypto = require("crypto");

class TursoSessionStore extends session.Store {
    constructor(client) {
        super();

        this.client = client;
    }

    getSessionKey(sid) {
        return crypto
            .createHash("sha256")
            .update(sid)
            .digest("hex");
    }

    async initialize() {
        await this.client.execute(`
            CREATE TABLE IF NOT EXISTS app_sessions (
                sid TEXT PRIMARY KEY,
                data TEXT NOT NULL,
                expires_at INTEGER NOT NULL
            )
        `);

        await this.client.execute(`
            CREATE INDEX IF NOT EXISTS idx_app_sessions_expiry
            ON app_sessions(expires_at)
        `);

        await this.client.execute({
            sql: `
                DELETE FROM app_sessions
                WHERE expires_at <= ?
            `,
            args: [Date.now()]
        });
    }

    get(sid, callback) {
        this.client.execute({
            sql: `
                SELECT data
                FROM app_sessions
                WHERE sid = ?
                AND expires_at > ?
            `,
            args: [
                this.getSessionKey(sid),
                Date.now()
            ]
        }).then(result => {
            const row = result.rows[0];

            return row
                ? JSON.parse(row.data)
                : null;
        }).then(
            data => callback(null, data),
            error => callback(error)
        );
    }

    set(sid, data, callback = () => {}) {
        Promise.resolve().then(async () => {
            const expiresAt = data.cookie?.expires
                ? new Date(data.cookie.expires).getTime()
                : Date.now() + 1000 * 60 * 60 * 4;

            if (!Number.isFinite(expiresAt)) {
                throw new Error(
                    "Invalid session expiration."
                );
            }

            await this.client.batch([
                {
                    sql: `
                        DELETE FROM app_sessions
                        WHERE expires_at <= ?
                    `,
                    args: [Date.now()]
                },
                {
                    sql: `
                        INSERT INTO app_sessions (
                            sid,
                            data,
                            expires_at
                        )
                        VALUES (?, ?, ?)
                        ON CONFLICT(sid)
                        DO UPDATE SET
                            data = excluded.data,
                            expires_at = excluded.expires_at
                    `,
                    args: [
                        this.getSessionKey(sid),
                        JSON.stringify(data),
                        expiresAt
                    ]
                }
            ], "write");
        }).then(
            () => callback(null),
            error => callback(error)
        );
    }

    destroy(sid, callback = () => {}) {
        this.client.execute({
            sql: `
                DELETE FROM app_sessions
                WHERE sid = ?
            `,
            args: [
                this.getSessionKey(sid)
            ]
        }).then(
            () => callback(null),
            error => callback(error)
        );
    }
}

module.exports = TursoSessionStore;