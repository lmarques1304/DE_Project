const fs = require("fs");
const path = require("path");

async function initializeTurso(client) {
    const transaction = await client.transaction("write");

    try {
        const tables = await transaction.execute(`
            SELECT name
            FROM sqlite_master
            WHERE type = 'table'
            AND name NOT GLOB 'sqlite_*'
        `);

        const tableNames = tables.rows.map(row => row.name);

        if (tableNames.includes("app_schema_version")) {
            const result = await transaction.execute(`
                SELECT version
                FROM app_schema_version
                WHERE id = 1
            `);

            const version = result.rows[0]?.version;

            if (version !== 1) {
                throw new Error(
                    "Unsupported Turso database version."
                );
            }

            await transaction.commit();

            console.log("Turso database already initialized.");

            return;
        }

        if (tableNames.length > 0) {
            throw new Error(
                "Existing Turso tables detected without a schema version."
            );
        }

        const schemaPath = path.join(__dirname, "schema.sql");

        const schema = fs.readFileSync(schemaPath, "utf8");

        const statements = schema
            .split(";")
            .map(statement => statement.trim())
            .filter(Boolean);

        await transaction.batch(statements);

        await transaction.execute(`
            CREATE TABLE proposal_comment_likes (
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
            )
        `);

        await transaction.execute(`
            CREATE TABLE app_schema_version (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                version INTEGER NOT NULL
            )
        `);

        await transaction.execute(`
            INSERT INTO app_schema_version (id, version)
            VALUES (1, 1)
        `);

        await transaction.commit();

        console.log("Turso database initialized successfully.");
    } catch (error) {
        try {
            await transaction.rollback();
        } catch {}

        throw error;
    } finally {
        transaction.close();
    }
}

module.exports = initializeTurso;