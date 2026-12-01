
const express = require("express");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const db = require("../database/database");

const router = express.Router();

const VERIFICATION_DURATION = 60 * 60 * 1000;

const studentDomains = (
    process.env.STUDENT_EMAIL_DOMAINS || "student.uc.pt"
)
    .split(",")
    .map(domain => domain.trim().toLowerCase())
    .filter(Boolean);

router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");

    if (req.method === "POST" && !req.is("application/json")) {
        return res.status(415).json({
            error: "JSON content is required."
        });
    }

    next();
});

function createVerificationToken() {
    return crypto.randomBytes(32).toString("hex");
}

function hashToken(token) {
    return crypto
        .createHash("sha256")
        .update(token)
        .digest("hex");
}

function publicUser(user) {
    return {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role
    };
}

router.post("/login", async (req, res) => {
    const { email, password } = req.body || {};

    if (
        typeof email !== "string" ||
        typeof password !== "string" ||
        !email.trim() ||
        !password ||
        Buffer.byteLength(password, "utf8") > 72
    ) {
        return res.status(400).json({
            error: "Please enter a valid email and password."
        });
    }

    const user = db.prepare(`
        SELECT
            id,
            name,
            email,
            password,
            role,
            email_verified
        FROM users
        WHERE email = ?
    `).get(email.trim().toLowerCase());

    if (!user || !(await bcrypt.compare(password, user.password))) {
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

    if (
        cleanEmail.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)
    ) {
        return res.status(400).json({
            error: "Please enter a valid email address."
        });
    }

    const domain = cleanEmail.split("@")[1];

    if (!studentDomains.includes(domain)) {
        return res.status(400).json({
            error: "Please use your University of Coimbra student email."
        });
    }

    if (
        password.length < 8 ||
        Buffer.byteLength(password, "utf8") > 72
    ) {
        return res.status(400).json({
            error: "Password must contain at least 8 characters and no more than 72 bytes."
        });
    }

    let newUserId = null;

    try {
        const { sendEmail } = require("../services/email");

        const hashedPassword = await bcrypt.hash(password, 12);
        const token = createVerificationToken();
        const tokenHash = hashToken(token);
        const expiresAt = Date.now() + VERIFICATION_DURATION;

        const createAccount = db.transaction(() => {
            const existing = db.prepare(`
                SELECT
                    u.id,
                    u.email_verified,
                    ev.expires_at
                FROM users u
                LEFT JOIN email_verifications ev
                    ON ev.user_id = u.id
                WHERE u.email = ?
            `).get(cleanEmail);

            if (existing) {
                if (
                    existing.email_verified === 1 ||
                    existing.expires_at > Date.now()
                ) {
                    return null;
                }

                db.prepare(`
                    DELETE FROM users
                    WHERE id = ?
                    AND email_verified = 0
                `).run(existing.id);
            }

            const result = db.prepare(`
                INSERT INTO users (
                    name,
                    email,
                    password,
                    role,
                    email_verified
                )
                VALUES (?, ?, ?, 'student', 0)
            `).run(
                cleanName,
                cleanEmail,
                hashedPassword
            );

            const userId = Number(result.lastInsertRowid);

            db.prepare(`
                INSERT INTO email_verifications (
                    user_id,
                    token_hash,
                    expires_at
                )
                VALUES (?, ?, ?)
            `).run(
                userId,
                tokenHash,
                expiresAt
            );

            return userId;
        });

        newUserId = createAccount();

        if (newUserId === null) {
            return res.status(409).json({
                error: "An account with this email already exists. If it is not verified, check your inbox."
            });
        }

        const baseUrl = (
            process.env.APP_URL ||
            `http://localhost:${process.env.PORT || 3000}`
        ).replace(/\/+$/, "");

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
                "To activate your account, open this link:",
                "",
                verificationLink,
                "",
                "This link expires in 1 hour.",
                "",
                "If you did not create this account, you can ignore this email."
            ].join("\n")
        });

        return res.status(201).json({
            message: "Account created! Check your email to verify your account."
        });

    } catch (error) {
        console.error("Registration error:", error);

        if (newUserId !== null) {
            db.prepare(`
                DELETE FROM users
                WHERE id = ?
                AND email_verified = 0
            `).run(newUserId);
        }

        if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
            return res.status(409).json({
                error: "An account with this email already exists."
            });
        }

        return res.status(503).json({
            error: "Unable to complete registration. Please try again later."
        });
    }
});

router.get("/verify-email", (req, res) => {
    const { token } = req.query;

    if (
        typeof token !== "string" ||
        !/^[a-f0-9]{64}$/.test(token)
    ) {
        return res.status(400).send(
            "Invalid verification link."
        );
    }

    const tokenHash = hashToken(token);

    const verifyAccount = db.transaction(() => {
        const verification = db.prepare(`
            SELECT
                ev.user_id,
                ev.expires_at,
                u.email_verified
            FROM email_verifications ev
            JOIN users u ON u.id = ev.user_id
            WHERE ev.token_hash = ?
        `).get(tokenHash);

        if (!verification) {
            return "invalid";
        }

        if (verification.expires_at <= Date.now()) {
            return "expired";
        }

        db.prepare(`
            UPDATE users
            SET email_verified = 1
            WHERE id = ?
        `).run(verification.user_id);

        db.prepare(`
            DELETE FROM email_verifications
            WHERE user_id = ?
        `).run(verification.user_id);

        return "success";
    });

    try {
        const result = verifyAccount();

        if (result === "invalid") {
            return res.status(400).send(
                "This verification link is invalid or has already been used."
            );
        }

        if (result === "expired") {
            return res.status(410).send(
                "This verification link has expired. Please register again."
            );
        }

        return res.redirect("/login.html?verified=1");

    } catch (error) {
        console.error("Email verification error:", error);

        return res.status(500).send(
            "Unable to verify your email."
        );
    }
});

router.get("/me", (req, res) => {
    if (!req.session.userId) {
        return res.json({ user: null });
    }

    const user = db.prepare(`
        SELECT
            id,
            name,
            email,
            role
        FROM users
        WHERE id = ?
        AND email_verified = 1
    `).get(req.session.userId);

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
            sameSite: "lax"
        });

        return res.json({
            message: "Logout successful."
        });
    });
});

module.exports = router;
