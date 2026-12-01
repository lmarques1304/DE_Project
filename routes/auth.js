const express = require("express");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const { sendEmail } = require("../services/email");

const router = express.Router();

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const VERIFICATION_DURATION = HOUR;
const EMAIL_LIMIT = 30;
const MAX_LIMIT_KEYS = 10000;

const studentDomains = (
    process.env.STUDENT_EMAIL_DOMAINS || "student.uc.pt"
)
    .split(",")
    .map(domain => domain.trim().toLowerCase())
    .filter(Boolean);

const limits = new Map();
let nextCleanup = 0;
let passwordOperations = 0;

const dummyPasswordHash = bcrypt.hashSync(
    crypto.randomBytes(32).toString("hex"),
    12
);

router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");

    if (req.method === "POST") {
        const expectedType = req.path === "/verify-email"
            ? "application/x-www-form-urlencoded"
            : "application/json";

        if (!req.is(expectedType)) {
            return res.status(415).json({
                error: "Unsupported content type."
            });
        }

        if (req.get("Sec-Fetch-Site") === "cross-site") {
            return res.status(403).json({
                error: "Cross-site requests are not allowed."
            });
        }
    }

    next();
});

function hashToken(token) {
    return crypto.createHash("sha256").update(token).digest("hex");
}

function validEmail(email) {
    return email.length <= 254 &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function validPassword(password) {
    return typeof password === "string" &&
        password.length > 0 &&
        Buffer.byteLength(password, "utf8") <= 72;
}

function validToken(token) {
    return typeof token === "string" &&
        /^[a-f0-9]{64}$/.test(token);
}

function publicUser(user) {
    return {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role
    };
}

function getIp(req) {
    return req.ip || req.socket.remoteAddress || "unknown";
}

function rejectLimit(res, seconds) {
    res.set("Retry-After", String(Math.max(1, Math.ceil(seconds))));

    res.status(429).json({
        error: "Too many requests. Please try again later."
    });

    return false;
}

function allowAttempt(res, key, maximum, duration) {
    const now = Date.now();

    if (now >= nextCleanup) {
        for (const [storedKey, entry] of limits) {
            if (entry.expiresAt <= now) {
                limits.delete(storedKey);
            }
        }

        nextCleanup = now + MINUTE;
    }

    let entry = limits.get(key);

    if (!entry || entry.expiresAt <= now) {
        if (!entry && limits.size >= MAX_LIMIT_KEYS) {
            return rejectLimit(res, 60);
        }

        entry = {
            count: 0,
            expiresAt: now + duration
        };

        limits.set(key, entry);
    }

    if (entry.count >= maximum) {
        return rejectLimit(res, (entry.expiresAt - now) / 1000);
    }

    entry.count++;

    return true;
}

async function passwordWork(callback) {
    if (passwordOperations >= 4) {
        const error = new Error("Authentication is busy.");
        error.code = "AUTH_BUSY";
        throw error;
    }

    passwordOperations++;

    try {
        return await callback();
    } finally {
        passwordOperations--;
    }
}

async function withTransaction(db, callback) {
    const transaction = await db.transaction("write");

    try {
        const result = await callback(transaction);
        await transaction.commit();
        return result;
    } catch (error) {
        try {
            await transaction.rollback();
        } catch {}

        throw error;
    } finally {
        transaction.close();
    }
}

function getBaseUrl() {
    const configuredUrl =
        process.env.APP_URL ||
        process.env.RENDER_EXTERNAL_URL;

    const production = process.env.NODE_ENV === "production";

    if (production && !configuredUrl) {
        throw new Error("Application URL is missing.");
    }

    const url = new URL(
        configuredUrl ||
        `http://localhost:${process.env.PORT || 3000}`
    );

    if (
        !["http:", "https:"].includes(url.protocol) ||
        (production && url.protocol !== "https:") ||
        url.username ||
        url.password ||
        url.pathname !== "/" ||
        url.search ||
        url.hash
    ) {
        throw new Error("Invalid application URL.");
    }

    return url.origin;
}

router.post("/login", async (req, res) => {
    if (!allowAttempt(res, `login:ip:${getIp(req)}`, 20, 15 * MINUTE)) {
        return;
    }

    const db = req.app.locals.turso;
    const { email, password } = req.body || {};

    const cleanEmail = typeof email === "string"
        ? email.trim().toLowerCase()
        : "";

    if (!validEmail(cleanEmail) || !validPassword(password)) {
        return res.status(400).json({
            error: "Please enter a valid email and password."
        });
    }

    if (!allowAttempt(
        res,
        `login:email:${hashToken(cleanEmail)}`,
        10,
        15 * MINUTE
    )) {
        return;
    }

    const result = await db.execute({
        sql: `
            SELECT id, name, email, password, role, email_verified
            FROM users
            WHERE email = ?
        `,
        args: [cleanEmail]
    });

    const user = result.rows[0];

    let matches;

    try {
        matches = await passwordWork(() =>
            bcrypt.compare(password, user?.password || dummyPasswordHash)
        );
    } catch (error) {
        if (error.code !== "AUTH_BUSY") throw error;

        return res.status(503).json({
            error: "Authentication is busy. Please try again shortly."
        });
    }

    if (!user || !matches) {
        return res.status(401).json({
            error: "Invalid email or password."
        });
    }

    if (user.email_verified !== 1) {
        return res.status(403).json({
            error: "Please verify your email before signing in."
        });
    }

    req.session.regenerate(error => {
        if (error) {
            return res.status(500).json({
                error: "Could not start session."
            });
        }

        req.session.userId = user.id;

        req.session.save(saveError => {
            if (saveError) {
                return res.status(500).json({
                    error: "Could not save session."
                });
            }

            res.json({
                message: "Login successful.",
                user: publicUser(user)
            });
        });
    });
});

router.post("/register", async (req, res) => {
    if (!allowAttempt(res, `register:ip:${getIp(req)}`, 5, HOUR)) {
        return;
    }

    const db = req.app.locals.turso;
    const { name, email, password } = req.body || {};

    if (
        typeof name !== "string" ||
        typeof email !== "string" ||
        typeof password !== "string"
    ) {
        return res.status(400).json({
            error: "All fields are required."
        });
    }

    const cleanName = name.trim();
    const cleanEmail = email.trim().toLowerCase();

    if (cleanName.length < 2 || cleanName.length > 100) {
        return res.status(400).json({
            error: "Name must contain between 2 and 100 characters."
        });
    }

    if (!validEmail(cleanEmail)) {
        return res.status(400).json({
            error: "Please enter a valid email address."
        });
    }

    if (!studentDomains.includes(cleanEmail.split("@")[1])) {
        return res.status(400).json({
            error: "Please use your University of Coimbra student email."
        });
    }

    if (!validPassword(password) || password.length < 8) {
        return res.status(400).json({
            error: "Password must contain at least 8 characters and no more than 72 bytes."
        });
    }

    if (!allowAttempt(
        res,
        `register:email:${hashToken(cleanEmail)}`,
        3,
        HOUR
    )) {
        return;
    }

    let newUserId = null;
    let tokenHash = null;

    const registrationMessage =
        "If registration can be completed, check your inbox for the verification link. If you already have a verified account, please sign in.";

    try {
        const baseUrl = getBaseUrl();

        const hashedPassword = await passwordWork(() =>
            bcrypt.hash(password, 12)
        );

        const token = crypto.randomBytes(32).toString("hex");
        tokenHash = hashToken(token);

        const result = await withTransaction(db, async transaction => {
            const now = Date.now();

            const existingResult = await transaction.execute({
                sql: `
                    SELECT u.id, u.email_verified, ev.expires_at
                    FROM users u
                    LEFT JOIN email_verifications ev ON ev.user_id = u.id
                    WHERE u.email = ?
                `,
                args: [cleanEmail]
            });

            const existing = existingResult.rows[0];

            if (
                existing &&
                (existing.email_verified === 1 || existing.expires_at > now)
            ) {
                return { status: "existing" };
            }

            await transaction.execute(`
                CREATE TABLE IF NOT EXISTS auth_email_attempts (
                    id INTEGER PRIMARY KEY,
                    created_at INTEGER NOT NULL
                )
            `);

            await transaction.execute({
                sql: "DELETE FROM auth_email_attempts WHERE created_at <= ?",
                args: [now - DAY]
            });

            const budget = await transaction.execute(`
                SELECT COUNT(*) AS total, MIN(created_at) AS oldest
                FROM auth_email_attempts
            `);

            if (Number(budget.rows[0].total) >= EMAIL_LIMIT) {
                return {
                    status: "limited",
                    retryAfter: (Number(budget.rows[0].oldest) + DAY - now) / 1000
                };
            }

            if (existing) {
                await transaction.execute({
                    sql: "DELETE FROM users WHERE id = ? AND email_verified = 0",
                    args: [existing.id]
                });
            }

            const inserted = await transaction.execute({
                sql: `
                    INSERT INTO users (name, email, password, role, email_verified)
                    VALUES (?, ?, ?, 'student', 0)
                    ON CONFLICT(email) DO NOTHING
                    RETURNING id
                `,
                args: [cleanName, cleanEmail, hashedPassword]
            });

            if (!inserted.rows.length) {
                return { status: "existing" };
            }

            const userId = Number(inserted.rows[0].id);

            await transaction.execute({
                sql: `
                    INSERT INTO email_verifications (user_id, token_hash, expires_at)
                    VALUES (?, ?, ?)
                `,
                args: [userId, tokenHash, now + VERIFICATION_DURATION]
            });

            await transaction.execute({
                sql: "INSERT INTO auth_email_attempts (created_at) VALUES (?)",
                args: [now]
            });

            return { status: "created", userId };
        });

        if (result.status === "limited") {
            rejectLimit(res, result.retryAfter);
            return;
        }

        if (result.status === "existing") {
            return res.status(202).json({
                message: registrationMessage
            });
        }

        newUserId = result.userId;

        const verificationLink =
            `${baseUrl}/api/auth/verify-email?token=${token}`;

        await sendEmail({
            to: cleanEmail,
            subject: "Verify your email — Uc Connect",
            text: [
                `Hello ${cleanName},`,
                "",
                "Welcome to Uc Connect!",
                "",
                "Open this link and enter the password you chose when registering:",
                "",
                verificationLink,
                "",
                "This link expires in 1 hour.",
                "",
                "If you did not create this account, do not confirm it."
            ].join("\n")
        });

        return res.status(202).json({
            message: registrationMessage
        });

    } catch (error) {
        console.error(
            "Registration error:",
            error.code || "Registration failed"
        );

        const rejectedByEmailService =
            /^BREVO_HTTP_(400|401|402|403|422|429)$/.test(error.code || "");

        if (newUserId !== null && rejectedByEmailService) {
            try {
                await db.execute({
                    sql: `
                        DELETE FROM users
                        WHERE id = ?
                        AND email_verified = 0
                        AND EXISTS (
                            SELECT 1
                            FROM email_verifications
                            WHERE user_id = users.id
                            AND token_hash = ?
                        )
                    `,
                    args: [newUserId, tokenHash]
                });
            } catch (cleanupError) {
                console.error(
                    "Registration cleanup error:",
                    cleanupError.code || "Cleanup failed"
                );
            }
        }

        return res.status(503).json({
            error: newUserId !== null && !rejectedByEmailService
                ? "Email delivery could not be confirmed. Check your inbox. If no email arrives, try registering again in one hour."
                : "Unable to complete registration. Please try again later."
        });
    }
});

function verificationHeaders(res) {
    res.set({
        "Content-Security-Policy": "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff"
    });
}

function verificationForm(res, token, status = 200, message = "") {
    return res.status(status).type("html").send(`<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Verify your email — Uc Connect</title>
</head>
<body>
    <main>
        <h1>Verify your email</h1>
        <p>Enter the password you chose when registering.</p>
        ${message ? `<p role="alert">${message}</p>` : ""}
        <form action="/api/auth/verify-email" method="post">
            <input type="hidden" name="token" value="${token}">
            <label for="password">Password</label>
            <input id="password" name="password" type="password"
                autocomplete="current-password" maxlength="72" required>
            <button type="submit">VERIFY EMAIL</button>
        </form>
        <p><a href="/login.html">Back to login</a></p>
    </main>
</body>
</html>`);
}

router.get("/verify-email", (req, res) => {
    verificationHeaders(res);

    const { token } = req.query;

    if (!validToken(token)) {
        return res.status(400).type("text").send("Invalid verification link.");
    }

    return verificationForm(res, token);
});

router.post("/verify-email", async (req, res) => {
    verificationHeaders(res);

    if (!allowAttempt(res, `verify:ip:${getIp(req)}`, 20, 15 * MINUTE)) {
        return;
    }

    const db = req.app.locals.turso;
    const { token, password } = req.body || {};

    if (!validToken(token)) {
        return res.status(400).type("text").send("Invalid verification link.");
    }

    const tokenHash = hashToken(token);

    if (!allowAttempt(res, `verify:token:${tokenHash}`, 5, 15 * MINUTE)) {
        return;
    }

    if (!validPassword(password)) {
        return verificationForm(res, token, 400, "Please enter a valid password.");
    }

    try {
        const result = await db.execute({
            sql: `
                SELECT u.id, u.password, ev.expires_at
                FROM email_verifications ev
                JOIN users u ON u.id = ev.user_id
                WHERE ev.token_hash = ? AND u.email_verified = 0
            `,
            args: [tokenHash]
        });

        const user = result.rows[0];

        if (!user) {
            return res.status(400).type("text").send(
                "This verification link is invalid or has already been used."
            );
        }

        if (user.expires_at <= Date.now()) {
            return res.status(410).type("text").send(
                "This verification link has expired. Please register again."
            );
        }

        const matches = await passwordWork(() =>
            bcrypt.compare(password, user.password)
        );

        if (!matches) {
            return verificationForm(res, token, 401, "Incorrect password.");
        }

        const verified = await withTransaction(db, async transaction => {
            const updated = await transaction.execute({
                sql: `
                    UPDATE users
                    SET email_verified = 1
                    WHERE id = ?
                    AND password = ?
                    AND email_verified = 0
                    AND EXISTS (
                        SELECT 1
                        FROM email_verifications
                        WHERE user_id = users.id
                        AND token_hash = ?
                        AND expires_at > ?
                    )
                    RETURNING id
                `,
                args: [user.id, user.password, tokenHash, Date.now()]
            });

            if (!updated.rows.length) return false;

            await transaction.execute({
                sql: `
                    DELETE FROM email_verifications
                    WHERE user_id = ? AND token_hash = ?
                `,
                args: [user.id, tokenHash]
            });

            return true;
        });

        if (!verified) {
            return res.status(400).type("text").send(
                "This verification link is no longer valid."
            );
        }

        return res.redirect(303, "/login.html?verified=1");

    } catch (error) {
        console.error(
            "Email verification error:",
            error.code || "Verification failed"
        );

        return res.status(503).type("text").send(
            "Unable to verify your email. Please try again later."
        );
    }
});

router.get("/me", async (req, res) => {
    const db = req.app.locals.turso;

    if (!req.session.userId) {
        return res.json({ user: null });
    }

    const result = await db.execute({
        sql: `
            SELECT id, name, email, role
            FROM users
            WHERE id = ?
            AND email_verified = 1
        `,
        args: [req.session.userId]
    });

    const user = result.rows[0];

    return res.json({
        user: user ? publicUser(user) : null
    });
});

router.post("/logout", (req, res) => {
    req.session.destroy(error => {
        if (error) {
            return res.status(500).json({
                error: "Could not log out."
            });
        }

        res.clearCookie("connect.sid", {
            path: "/",
            httpOnly: true,
            secure: process.env.NODE_ENV === "production",
            sameSite: "lax"
        });

        return res.json({
            message: "Logout successful."
        });
    });
});

module.exports = router;