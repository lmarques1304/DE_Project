const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const defaults = require("../default_values.json");

const importKey = "default-values-turso-v1";
const day = 86400;

const topics = [
    ["Workshops and Skills", "workshops-and-skills"],
    ["Study Spaces", "study-spaces"],
    ["Canteens and Food", "canteens-and-food"],
    ["Sports and Culture", "sports-and-culture"],
    ["Academic Life", "academic-life"],
    ["Student Well-Being", "student-well-being"],
    ["Events and Traditions", "events-and-traditions"],
    ["Campus Mobility", "campus-mobility"]
];

const entities = [
    ["Academic Association of Coimbra", "AAC", 50],
    ["University of Coimbra", "UC", 100],
    ["Computer Science Students Association", "NEI", 30],
    ["Social Services of the University of Coimbra", "SASUC", 50]
];

const finishedTopics = new Set([
    "workshops-and-skills",
    "study-spaces",
    "canteens-and-food"
]);

const home = defaults.home_page;

const proposals = [
    ...home.proposals_to_support.map(item => ({
        ...item,
        status: "support"
    })),
    ...home.accepted_proposals.map(item => ({
        ...item,
        status: "voting"
    })),
    ...home.confirmed_decisions.map(item => ({
        ...item,
        status: "confirmed"
    })),
    ...home.cancelled_rejected_proposals.map(item => ({
        ...item,
        status: item.state
    }))
];

const messages = [
    ...defaults.debate_page.debate_messages,
    ...defaults.debate_page.most_liked_messages
];

function getDeadlineDays(value) {
    const match = String(value || "").match(
        /Ends in (\d+) days?/i
    );

    return match ? Number(match[1]) : 7;
}

function scaleVotes(yes, no, maximum) {
    const total = yes + no;

    if (total <= maximum) {
        return { yes, no };
    }

    let scaledYes = Math.round(
        yes / total * maximum
    );

    if (yes > 0 && no > 0) {
        scaledYes = Math.max(
            1,
            Math.min(maximum - 1, scaledYes)
        );
    }

    return {
        yes: scaledYes,
        no: maximum - scaledYes
    };
}

function getRejectionReason(description) {
    const reason = description
        .split(/(?<=[.!?])\s+/)
        .find(sentence => /^Rejected\b/i.test(sentence));

    if (!reason) {
        throw new Error(
            "Missing rejection justification in default values."
        );
    }

    return reason;
}

async function insertRows(
    db,
    table,
    columns,
    rows,
    returning = ""
) {
    if (!rows.length) return [];

    const statements = [];

    const placeholders =
        `(${columns.map(() => "?").join(", ")})`;

    for (let i = 0; i < rows.length; i += 50) {
        const chunk = rows.slice(i, i + 50);

        statements.push({
            sql: `
                INSERT INTO ${table}
                (${columns.join(", ")})
                VALUES ${chunk.map(() => placeholders).join(", ")}
                ${returning ? `RETURNING ${returning}` : ""}
            `,
            args: chunk.flat()
        });
    }

    const results = await db.batch(statements);

    return results.flatMap(
        result => result.rows
    );
}

async function alreadyImported(db) {
    const table = await db.execute(`
        SELECT name
        FROM sqlite_master
        WHERE type = 'table'
        AND name = 'seed_imports'
    `);

    if (!table.rows.length) {
        return false;
    }

    const result = await db.execute({
        sql: `
            SELECT name
            FROM seed_imports
            WHERE name = ?
        `,
        args: [importKey]
    });

    return result.rows.length > 0;
}

async function seedTurso(client) {
    if (process.env.SEED_DEMO_DATA !== "true") {
        console.log("Demo data import disabled.");
        return;
    }

    if (await alreadyImported(client)) {
        console.log("Turso demo data already imported.");
        return;
    }

    const adminEmail = (
        process.env.ADMIN_EMAIL || ""
    ).trim().toLowerCase();

    const passwords = [
        process.env.ADMIN_PASSWORD,
        process.env.DEMO_STUDENT_1_PASSWORD,
        process.env.DEMO_STUDENT_2_PASSWORD
    ];

    if (
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail) ||
        adminEmail.length > 254 ||
        /^student\d+@instantdemocracy\.test$/.test(adminEmail)
    ) {
        throw new Error("Invalid ADMIN_EMAIL.");
    }

    if (
        passwords.some(password =>
            !password ||
            password.length < 16 ||
            Buffer.byteLength(password, "utf8") > 72
        ) ||
        new Set(passwords).size !== passwords.length
    ) {
        throw new Error(
            "Configure three distinct passwords of at least 16 characters and at most 72 bytes."
        );
    }

    const minimumVotes =
        process.env.SEED_ENTITY_MINIMUM_VOTES
            ? Number(process.env.SEED_ENTITY_MINIMUM_VOTES)
            : null;

    if (
        minimumVotes !== null &&
        (
            !Number.isSafeInteger(minimumVotes) ||
            minimumVotes < 1
        )
    ) {
        throw new Error("Invalid minimum voting quorum.");
    }

    const [
        adminHash,
        student1Hash,
        student2Hash,
        exampleHash
    ] = await Promise.all([
        ...passwords.map(password =>
            bcrypt.hash(password, 12)
        ),
        bcrypt.hash(
            crypto.randomBytes(32).toString("hex"),
            12
        )
    ]);

    const names = [
        ...new Set(
            [...proposals, ...messages]
                .map(item => item.author)
                .filter(name => name !== "Anonymous")
        )
    ];

    if (names.length > 48) {
        throw new Error(
            "Not enough example student accounts."
        );
    }

    const transaction =
        await client.transaction("write");

    try {
        if (await alreadyImported(transaction)) {
            await transaction.commit();
            return;
        }

        const existing = await transaction.execute(`
            SELECT (
                EXISTS (SELECT 1 FROM users)
                OR EXISTS (SELECT 1 FROM topics)
                OR EXISTS (SELECT 1 FROM entities)
                OR EXISTS (SELECT 1 FROM proposals)
                OR EXISTS (SELECT 1 FROM debate_messages)
            ) AS has_data
        `);

        if (existing.rows[0].has_data) {
            throw new Error(
                "Demo import requires an empty application database."
            );
        }

        const now = Math.floor(Date.now() / 1000);

        const userCreatedAt = new Date(
            (now - 60 * day) * 1000
        ).toISOString()
            .slice(0, 19)
            .replace("T", " ");

        const userRows = [
            [
                "AAC Administrator",
                adminEmail,
                adminHash,
                "admin",
                1,
                userCreatedAt
            ]
        ];

        for (let i = 1; i <= 51; i++) {
            const name = i > 2
                ? names[i - 3] || `Student ${i}`
                : `Student ${i}`;

            const hash = i === 1
                ? student1Hash
                : i === 2
                    ? student2Hash
                    : exampleHash;

            userRows.push([
                name,
                `student${i}@instantdemocracy.test`,
                hash,
                "student",
                1,
                userCreatedAt
            ]);
        }

        const users = await insertRows(
            transaction,
            "users",
            [
                "name",
                "email",
                "password",
                "role",
                "email_verified",
                "created_at"
            ],
            userRows,
            "id, email"
        );

        const userIds = new Map(
            users.map(user => [
                user.email,
                user.id
            ])
        );

        const adminId = userIds.get(adminEmail);

        const students = Array.from(
            { length: 51 },
            (_, i) => userIds.get(
                `student${i + 1}@instantdemocracy.test`
            )
        );

        const authors = new Map(
            names.map((name, i) => [
                name,
                students[i + 2]
            ])
        );

        const anonymousAuthor =
            students[names.length + 2];

        function getAuthorId(name) {
            const id = name === "Anonymous"
                ? anonymousAuthor
                : authors.get(name);

            if (!id) {
                throw new Error(
                    "Unknown example author."
                );
            }

            return id;
        }

        const topicRows = topics.map(
            ([name, slug]) => {
                const finished =
                    finishedTopics.has(slug);

                return [
                    name,
                    slug,
                    finished ? 1 : 0,
                    finished ? now - 37 * day : null,
                    finished ? now - 30 * day : null
                ];
            }
        );

        const insertedTopics = await insertRows(
            transaction,
            "topics",
            [
                "name",
                "slug",
                "is_active",
                "debate_starts_at",
                "debate_ends_at"
            ],
            topicRows,
            "id, name"
        );

        const topicIds = new Map(
            insertedTopics.map(topic => [
                topic.name,
                topic.id
            ])
        );

        const insertedEntities = await insertRows(
            transaction,
            "entities",
            [
                "name",
                "abbreviation",
                "minimum_votes"
            ],
            entities.map(
                ([name, abbreviation, votes]) => [
                    name,
                    abbreviation,
                    minimumVotes ?? votes
                ]
            ),
            "id, abbreviation, minimum_votes"
        );

        const entityMap = new Map(
            insertedEntities.map(entity => [
                entity.abbreviation,
                entity
            ])
        );

        const proposalRows = [];
        const details = [];

        for (const item of proposals) {
            const authorId = getAuthorId(item.author);
            const topicId = topicIds.get(item.topic);

            if (!topicId) {
                throw new Error(
                    "Unknown example topic."
                );
            }

            const supporters = students.filter(
                id => id !== authorId
            );

            const availableVoters = supporters.filter(
                id =>
                    id !== students[0] &&
                    id !== students[1]
            );

            const hasVoting = [
                "voting",
                "confirmed",
                "cancelled"
            ].includes(item.status);

            const selectedEntities = hasVoting
                ? [
                    ...new Set(
                        String(item.entities || "AAC")
                            .split(",")
                            .map(value => value.trim())
                    )
                ].map(
                    abbreviation => entityMap.get(abbreviation)
                )
                : [];

            if (selectedEntities.some(entity => !entity)) {
                throw new Error(
                    "Unknown example entity."
                );
            }

            const quorum = hasVoting
                ? Math.ceil(
                    selectedEntities.reduce(
                        (sum, entity) =>
                            sum + entity.minimum_votes,
                        0
                    ) / selectedEntities.length
                )
                : null;

            let createdAt;
            let supportDeadline;
            let votingStart = null;
            let votingDeadline = null;
            let reviewedAt = null;
            let closedAt = null;
            let rejectionReason = null;
            let outcomeReason = null;

            if (item.status === "support") {
                supportDeadline =
                    now + getDeadlineDays(item.deadline) * day;

                createdAt =
                    supportDeadline - 7 * day;

            } else if (hasVoting) {
                votingDeadline =
                    item.status === "voting"
                        ? now + getDeadlineDays(item.deadline) * day
                        : now - 2 * day;

                votingStart =
                    votingDeadline - 7 * day;

                createdAt =
                    votingStart - 8 * day;

                supportDeadline =
                    createdAt + 7 * day;

                reviewedAt = votingStart;

                closedAt =
                    item.status === "voting"
                        ? null
                        : votingDeadline;

            } else if (item.status === "rejected") {
                createdAt = now - 10 * day;

                supportDeadline =
                    createdAt + 7 * day;

                reviewedAt = now - 2 * day;

                closedAt = reviewedAt;

                rejectionReason = getRejectionReason(
                    item.big_description
                );

            } else {
                throw new Error(
                    "Unknown example proposal status."
                );
            }

            const votes = scaleVotes(
                Number(item.votes_in_favor || 0),
                Number(item.votes_against || 0),
                availableVoters.length
            );

            const confirmed =
                votes.yes + votes.no >= quorum &&
                votes.yes > votes.no;

            if (item.status === "confirmed") {
                if (!confirmed) {
                    throw new Error(
                        "Invalid confirmed example result."
                    );
                }

                outcomeReason =
                    "The proposal was approved by the community.";
            }

            if (item.status === "cancelled") {
                if (confirmed) {
                    throw new Error(
                        "Invalid cancelled example result."
                    );
                }

                outcomeReason =
                    votes.yes + votes.no < quorum
                        ? "The minimum voting quorum was not reached."
                        : votes.yes === votes.no
                            ? "The vote ended in a tie."
                            : "The majority voted against the proposal.";
            }

            proposalRows.push([
                topicId,
                authorId,
                item.title,
                item.big_description,
                item.author === "Anonymous" ? 1 : 0,
                item.status,
                50,
                1,
                createdAt,
                closedAt ?? reviewedAt ?? createdAt,
                supportDeadline,
                votingStart,
                votingDeadline,
                quorum,
                reviewedAt === null ? null : adminId,
                reviewedAt,
                rejectionReason,
                outcomeReason,
                closedAt
            ]);

            details.push({
                item,
                authorId,
                createdAt,
                votingStart,
                hasVoting,
                selectedEntities,
                supporters,
                availableVoters,
                votes
            });
        }

        const insertedProposals = await insertRows(
            transaction,
            "proposals",
            [
                "topic_id",
                "author_id",
                "title",
                "description",
                "anonymous",
                "status",
                "support_threshold",
                "current_version",
                "created_at",
                "updated_at",
                "support_deadline",
                "voting_started_at",
                "voting_deadline",
                "quorum",
                "reviewed_by",
                "reviewed_at",
                "rejection_reason",
                "outcome_reason",
                "closed_at"
            ],
            proposalRows,
            "id, title"
        );

        const proposalIds = new Map(
            insertedProposals.map(proposal => [
                proposal.title,
                proposal.id
            ])
        );

        if (proposalIds.size !== proposals.length) {
            throw new Error(
                "Duplicate example proposal titles."
            );
        }

        const versions = [];
        const supports = [];
        const associations = [];
        const voteRows = [];

        for (const detail of details) {
            const {
                item,
                authorId,
                createdAt,
                votingStart,
                hasVoting,
                selectedEntities,
                supporters,
                availableVoters,
                votes
            } = detail;

            const proposalId =
                proposalIds.get(item.title);

            versions.push([
                proposalId,
                1,
                item.title,
                item.big_description,
                authorId,
                createdAt
            ]);

            const selectedSupporters =
                item.status === "support"
                    ? availableVoters.slice(
                        0,
                        Math.min(
                            Number(item.supportes || 0),
                            49
                        )
                    )
                    : supporters.slice(0, 50);

            for (const studentId of selectedSupporters) {
                supports.push([
                    proposalId,
                    studentId,
                    1,
                    createdAt + 1
                ]);
            }

            for (const entity of selectedEntities) {
                associations.push([
                    proposalId,
                    entity.id
                ]);
            }

            if (hasVoting) {
                for (
                    let i = 0;
                    i < votes.yes + votes.no;
                    i++
                ) {
                    voteRows.push([
                        proposalId,
                        availableVoters[i],
                        i < votes.yes ? "yes" : "no",
                        Math.min(now, votingStart + 1)
                    ]);
                }
            }
        }

        await insertRows(
            transaction,
            "proposal_versions",
            [
                "proposal_id",
                "version",
                "title",
                "description",
                "edited_by",
                "created_at"
            ],
            versions
        );

        await insertRows(
            transaction,
            "proposal_supports",
            [
                "proposal_id",
                "user_id",
                "version",
                "created_at"
            ],
            supports
        );

        await insertRows(
            transaction,
            "proposal_entities",
            [
                "proposal_id",
                "entity_id"
            ],
            associations
        );

        await insertRows(
            transaction,
            "votes",
            [
                "proposal_id",
                "user_id",
                "vote",
                "created_at"
            ],
            voteRows
        );

        const workshopTopic =
            topicIds.get("Workshops and Skills");

        const messageTime =
            now - 30 * day - 1;

        const maximumLikes = Math.max(
            1,
            ...messages.map(
                message => Number(message.likes || 0)
            )
        );

        const likeRows = [];

        const insertedMessages =
            await transaction.batch(
                messages.map(message => ({
                    sql: `
                        INSERT INTO debate_messages (
                            topic_id,
                            author_id,
                            content,
                            anonymous,
                            created_at
                        )
                        VALUES (?, ?, ?, ?, ?)
                        RETURNING id
                    `,
                    args: [
                        workshopTopic,
                        getAuthorId(message.author),
                        message.text,
                        message.author === "Anonymous" ? 1 : 0,
                        messageTime
                    ]
                }))
            );

        messages.forEach((message, index) => {
            const messageId =
                insertedMessages[index].rows[0].id;

            const availableUsers = students.filter(
                id =>
                    id !== getAuthorId(message.author) &&
                    id !== students[0] &&
                    id !== students[1]
            );

            const likes = Math.round(
                Number(message.likes || 0) /
                maximumLikes *
                availableUsers.length
            );

            for (
                const studentId of availableUsers.slice(0, likes)
            ) {
                likeRows.push([
                    messageId,
                    studentId,
                    messageTime
                ]);
            }
        });

        await insertRows(
            transaction,
            "debate_likes",
            [
                "message_id",
                "user_id",
                "created_at"
            ],
            likeRows
        );

        await transaction.execute(`
            CREATE TABLE IF NOT EXISTS seed_imports (
                name TEXT PRIMARY KEY,
                imported_at INTEGER NOT NULL
            )
        `);

        await transaction.execute({
            sql: `
                INSERT INTO seed_imports (
                    name,
                    imported_at
                )
                VALUES (?, ?)
            `,
            args: [
                importKey,
                now
            ]
        });

        await transaction.commit();

        console.log(
            "Turso demo data imported successfully."
        );

    } catch (error) {
        try {
            await transaction.rollback();
        } catch {}

        throw error;

    } finally {
        transaction.close();
    }
}

module.exports = seedTurso;