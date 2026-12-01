require("dotenv").config();

const express = require("express");
const session = require("express-session");
const path = require("path");

const db = require("./database/database");
const createTursoClient = require("./database/turso");
const initializeTurso = require("./database/initialize_turso");

require("./database/migrate_comments");

const refreshLifecycle = require("./database/lifecycle");

const homeRoutes = require("./routes/home");
const authRoutes = require("./routes/auth");
const debateRoutes = require("./routes/debates");
const commentRoutes = require("./routes/comments");
const proposalRoutes = require("./routes/proposals");
const authorRoutes = require("./routes/author");
const adminRoutes = require("./routes/admin");

const app = express();
const PORT = process.env.PORT || 3000;

if (
    !process.env.SESSION_SECRET ||
    process.env.SESSION_SECRET.length < 32
) {
    throw new Error(
        "Configure a secure SESSION_SECRET in the .env file."
    );
}

app.disable("x-powered-by");

app.use(express.urlencoded({ extended: true }));
app.use(express.json());

app.use(session({
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        secure: false,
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

app.get("/api/health", (req, res) => {
    res.json({ status: "ok" });
});

app.use("/admin_aac", (req, res, next) => {
    res.set("Cache-Control", "no-store");

    if (!req.session.userId) {
        return res.redirect("/login.html");
    }

    const user = db.prepare(`
        SELECT id, role
        FROM users
        WHERE id = ?
        AND email_verified = 1
    `).get(req.session.userId);

    if (!user) {
        return res.redirect("/login.html");
    }

    if (user.role !== "admin") {
        return res.status(403).send("Access denied.");
    }

    next();
});

app.use("/author_proposal", (req, res, next) => {
    res.set("Cache-Control", "no-store");

    if (!req.session.userId) {
        return res.redirect("/login.html");
    }

    const id = Number(req.query.id);

    if (!Number.isSafeInteger(id) || id <= 0) {
        return res.redirect("/home_page.html");
    }

    const proposal = db.prepare(`
        SELECT p.id
        FROM proposals p
        JOIN users u ON u.id = p.author_id
        WHERE p.id = ?
        AND p.author_id = ?
        AND u.role = 'student'
        AND u.email_verified = 1
    `).get(
        id,
        req.session.userId
    );

    if (!proposal) {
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
    res.sendFile(
        path.join(__dirname, "home_page.html")
    );
});

app.get(/^\/[a-zA-Z0-9_-]+\.(html|svg)$/, (req, res) => {
    res.sendFile(req.path.slice(1), {
        root: __dirname
    });
});

app.get("/default_values.json", (req, res) => {
    res.sendFile(
        path.join(__dirname, "default_values.json")
    );
});

app.use("/api", (req, res) => {
    res.status(404).json({
        error: "API endpoint not found."
    });
});

app.use("/api", (error, req, res, next) => {
    console.error(error);

    if (res.headersSent) {
        return next(error);
    }

    res.status(500).json({
        error: "Internal server error."
    });
});

refreshLifecycle();

setInterval(() => {
    try {
        refreshLifecycle();
    } catch (error) {
        console.error(
            "Lifecycle update failed:",
            error
        );
    }
}, 1000).unref();

async function initializeTursoDatabase() {
    let turso;

    try {
        turso = createTursoClient();

        await turso.execute("SELECT 1");

        console.log("Turso connection successful.");

        await initializeTurso(turso);
    } catch (error) {
        console.error(
            "Turso initialization failed:",
            error.code || "Initialization error"
        );
    } finally {
        if (turso) {
            turso.close();
        }
    }
}

initializeTursoDatabase();

app.listen(PORT, "0.0.0.0", () => {
    console.log(
        `Instant Democracy running on port ${PORT}`
    );
});