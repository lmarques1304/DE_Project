require("dotenv").config();

const express = require("express");
const session = require("express-session");
const path = require("path");

const createTursoClient = require("./database/turso");
const initializeTurso = require("./database/initialize_turso");
const seedTurso = require("./database/seed_turso");
const TursoSessionStore = require("./database/session_store");
const refreshLifecycle = require("./database/lifecycle_turso");

const homeRoutes = require("./routes/home");
const authRoutes = require("./routes/auth");
const debateRoutes = require("./routes/debates");
const commentRoutes = require("./routes/comments");
const proposalRoutes = require("./routes/proposals");
const authorRoutes = require("./routes/author");
const adminRoutes = require("./routes/admin");
const voteRoutes = require("./routes/votes");

const app = express();
const PORT = process.env.PORT || 3000;
const isProduction = process.env.NODE_ENV === "production";

if (
    !process.env.SESSION_SECRET ||
    process.env.SESSION_SECRET.length < 32
) {
    throw new Error("Configure a secure SESSION_SECRET.");
}

const configuredUrl =
    process.env.APP_URL || process.env.RENDER_EXTERNAL_URL;

if (isProduction && !configuredUrl) {
    throw new Error("Application URL is missing.");
}

let configuredOrigin = null;

if (configuredUrl) {
    const url = new URL(configuredUrl);

    if (
        !["http:", "https:"].includes(url.protocol) ||
        (isProduction && url.protocol !== "https:") ||
        url.username ||
        url.password ||
        url.pathname !== "/" ||
        url.search ||
        url.hash
    ) {
        throw new Error("Invalid application URL.");
    }

    configuredOrigin = url.origin;
}

app.disable("x-powered-by");

if (isProduction) {
    app.set("trust proxy", 1);
}

app.use((req, res, next) => {
    res.set({
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "strict-origin-when-cross-origin"
    });

    next();
});

app.use("/api", (req, res, next) => {
    res.set("Cache-Control", "no-store");

    if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
        return next();
    }

    const verificationForm =
        req.method === "POST" && req.path === "/auth/verify-email";

    const expectedType = verificationForm
        ? "application/x-www-form-urlencoded"
        : "application/json";

    if (!req.is(expectedType)) {
        return res.status(415).json({
            error: "Unsupported content type."
        });
    }

    const origin = req.get("Origin");
    const expectedOrigin = configuredOrigin ||
        `${req.protocol}://${req.get("host")}`;

    if (
        req.get("Sec-Fetch-Site") === "cross-site" ||
        (origin && origin !== expectedOrigin &&
            !(verificationForm && origin === "null"))
    ) {
        return res.status(403).json({
            error: "Cross-site requests are not allowed."
        });
    }

    next();
});

app.use("/api", express.json({
    limit: "32kb"
}));

app.use("/api", express.urlencoded({
    extended: false,
    limit: "8kb",
    parameterLimit: 10
}));

async function startServer() {
    const turso = createTursoClient();

    try {
        await turso.execute("SELECT 1");
        console.log("Turso connection successful.");

        await initializeTurso(turso);
        await seedTurso(turso);

        app.locals.turso = turso;

        const sessionStore = new TursoSessionStore(turso);

        await sessionStore.initialize();
        console.log("Turso session store initialized successfully.");

        app.get("/api/health", (req, res) => {
            res.json({ status: "ok" });
        });

        app.use(session({
            store: sessionStore,
            secret: process.env.SESSION_SECRET,
            resave: false,
            saveUninitialized: false,
            rolling: false,
            cookie: {
                httpOnly: true,
                secure: isProduction,
                sameSite: "lax",
                maxAge: 1000 * 60 * 60 * 4
            }
        }));

        app.use("/api/home", homeRoutes);
        app.use("/api/auth", authRoutes);
        app.use("/api/debates", debateRoutes);
        app.use("/api/comments", commentRoutes);
        app.use("/api/proposals", proposalRoutes);
        app.use("/api/author", authorRoutes);
        app.use("/api/admin", adminRoutes);
        app.use("/api/votes", voteRoutes);

        app.use("/admin_aac", async (req, res, next) => {
            res.set("Cache-Control", "no-store");

            if (!req.session.userId) {
                return res.redirect("/login.html");
            }

            const result = await turso.execute({
                sql: `
                    SELECT id, role
                    FROM users
                    WHERE id = ?
                    AND email_verified = 1
                `,
                args: [req.session.userId]
            });

            const user = result.rows[0];

            if (!user) {
                return res.redirect("/login.html");
            }

            if (user.role !== "admin") {
                return res.status(403).send("Access denied.");
            }

            next();
        });

        app.use("/author_proposal", async (req, res, next) => {
            res.set("Cache-Control", "no-store");

            if (!req.session.userId) {
                return res.redirect("/login.html");
            }

            const id = Number(req.query.id);

            if (!Number.isSafeInteger(id) || id <= 0) {
                return res.redirect("/home_page.html");
            }

            const result = await turso.execute({
                sql: `
                    SELECT p.id
                    FROM proposals p
                    JOIN users u ON u.id = p.author_id
                    WHERE p.id = ?
                    AND p.author_id = ?
                    AND u.role = 'student'
                    AND u.email_verified = 1
                `,
                args: [id, req.session.userId]
            });

            if (!result.rows[0]) {
                return res.status(403).send("Access denied.");
            }

            next();
        });

        const publicFolders = [
            "js",
            "admin_aac",
            "author_proposal"
        ];

        publicFolders.forEach(folder => {
            app.use(
                `/${folder}`,
                express.static(path.join(__dirname, folder), {
                    dotfiles: "deny",
                    index: false
                })
            );
        });

        app.get("/", (req, res) => {
            res.sendFile(path.join(__dirname, "home_page.html"));
        });

        app.get(/^\/[a-zA-Z0-9_-]+\.(html|svg)$/, (req, res) => {
            res.sendFile(req.path.slice(1), {
                root: __dirname
            });
        });

        app.get("/default_values.json", (req, res) => {
            res.sendFile(path.join(__dirname, "default_values.json"));
        });

        app.use("/api", (req, res) => {
            res.status(404).json({
                error: "API endpoint not found."
            });
        });

        app.use((error, req, res, next) => {
            if (res.headersSent) {
                return next(error);
            }

            const messages = {
                400: "Invalid request.",
                403: "Access denied.",
                404: "Resource not found.",
                413: "Request is too large.",
                415: "Unsupported content type."
            };

            const status = Object.hasOwn(messages, error.status)
                ? Number(error.status)
                : 500;

            const message = messages[status] || "Internal server error.";

            if (status === 500) {
                console.error(
                    "Request failed:",
                    error.code || error.name || "Unknown error"
                );
            }

            if (req.path === "/api" || req.path.startsWith("/api/")) {
                return res.status(status).json({ error: message });
            }

            res.status(status).send(message);
        });

        await refreshLifecycle(turso);

        const server = app.listen(PORT, "0.0.0.0", () => {
            console.log(`Instant Democracy running on port ${PORT}`);
        });

        server.on("error", error => {
            console.error(
                "Server failed:",
                error.code || error.name || "Unknown error"
            );

            turso.close();
            process.exit(1);
        });

        let shuttingDown = false;

        function shutdown() {
            if (shuttingDown) return;

            shuttingDown = true;

            server.close(() => {
                turso.close();
                process.exit(0);
            });

            setTimeout(() => {
                turso.close();
                process.exit(1);
            }, 10000).unref();
        }

        process.on("SIGTERM", shutdown);
        process.on("SIGINT", shutdown);

    } catch (error) {
        turso.close();
        throw error;
    }
}

startServer().catch(error => {
    console.error(
        "Server initialization failed:",
        error.code || error.name || "Initialization error"
    );

    process.exit(1);
});