
const Database = require("better-sqlite3");
const path = require("path");
const fs = require("fs");

const databasePath = path.join(__dirname, "instantDemocracy.db");
const schemaPath = path.join(__dirname, "schema.sql");

const db = new Database(databasePath);

try {
    db.pragma("foreign_keys = ON");
    db.pragma("busy_timeout = 5000");

    const version = db.pragma("user_version", {
        simple: true
    });

    if (version === 0) {
        const existingTables = db.prepare(`
            SELECT name
            FROM sqlite_master
            WHERE type = 'table'
            AND name NOT LIKE 'sqlite_%'
        `).all();

        if (existingTables.length > 0) {
            throw new Error(
                "An older database already exists. Back it up before initializing the new database."
            );
        }

        const schema = fs.readFileSync(schemaPath, "utf8");

        const initialize = db.transaction(() => {
            db.exec(schema);
            db.pragma("user_version = 1");
        });

        initialize();
    } else if (version !== 1) {
        throw new Error("Unsupported database version.");
    }

    console.log("Database initialized successfully.");
} catch (error) {
    db.close();
    throw error;
}

module.exports = db;
