require("dotenv").config();

if (process.env.NODE_ENV === "production") {
    throw new Error("Example data cannot be imported in production.");
}

const db = require("./database");
const bcrypt = require("bcryptjs");
const path = require("path");
const defaults = require("../default_values.json");

const now = Math.floor(Date.now() / 1000);
const day = 86400;

const minimumVotes = process.env.SEED_ENTITY_MINIMUM_VOTES
    ? Number(process.env.SEED_ENTITY_MINIMUM_VOTES)
    : null;

const importKey = "default-values-v1";

if (
    minimumVotes !== null &&
    (
        !Number.isSafeInteger(minimumVotes) ||
        minimumVotes < 1
    )
) {
    throw new Error("Invalid minimum voting quorum.");
}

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

const previousProposals = [
    "Extended Library Opening Hours",
    "Additional Group Study Rooms",
    "More Charging Stations",
    "Twenty-Four-Hour Study Area",
    "Private Study Pods",
    "Outdoor Study Furniture"
];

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

function getOrCreateUser(name, email, password, role) {
    const existing = db.prepare(`
        SELECT id, name, role, email_verified
        FROM users
        WHERE email = ?
    `).get(email);

    if (existing) {
        if (
            existing.role !== role ||
            existing.email_verified !== 1
        ) {
            throw new Error(`Unexpected account: ${email}`);
        }

        return existing.id;
    }

    const hash = bcrypt.hashSync(password, 10);

    const result = db.prepare(`
        INSERT INTO users (
            name,
            email,
            password,
            role,
            email_verified,
            created_at
        )
        VALUES (?, ?, ?, ?, 1, datetime(?, 'unixepoch'))
    `).run(
        name,
        email,
        hash,
        role,
        now - 60 * day
    );

    return Number(result.lastInsertRowid);
}

function getTopicId(name) {
    const topic = db.prepare(`
        SELECT id
        FROM topics
        WHERE name = ?
    `).get(name);

    if (!topic) {
        throw new Error(`Topic not found: ${name}`);
    }

    return topic.id;
}

function getDeadlineDays(value) {
    const match = String(value || "").match(
        /Ends in (\d+) days?/i
    );

    return match ? Number(match[1]) : 7;
}

function scaleVotes(yes, no, maximum) {
    const total = yes + no;

    if (total <= maximum) {
        return {
            yes,
            no
        };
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
    const sentences = description.split(
        /(?<=[.!?])\s+/
    );

    const reason = sentences.find(sentence =>
        /^Rejected\b/i.test(sentence)
    );

    if (!reason) {
        throw new Error(
            "Missing rejection justification in default values."
        );
    }

    return reason;
}

const seed = db.transaction(() => {
    db.exec(`
        CREATE TABLE IF NOT EXISTS seed_imports (
            name TEXT PRIMARY KEY,
            imported_at INTEGER NOT NULL
        )
    `);

    const imported = db.prepare(`
        SELECT name
        FROM seed_imports
        WHERE name = ?
    `).get(importKey);

    if (imported) {
        return false;
    }

    const adminId = getOrCreateUser(
        "AAC Administrator",
        "admin@instantdemocracy.test",
        "AdminDemo2026!",
        "admin"
    );

    const students = [];

    for (let i = 1; i <= 51; i++) {
        const id = getOrCreateUser(
            `Student ${i}`,
            `student${i}@instantdemocracy.test`,
            "StudentDemo2026!",
            "student"
        );

        students.push(id);
    }

    const insertTopic = db.prepare(`
        INSERT INTO topics (
            name,
            slug,
            is_active,
            debate_starts_at,
            debate_ends_at
        )
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(slug) DO NOTHING
    `);

    const finishedTopics = new Set([
        "workshops-and-skills",
        "study-spaces",
        "canteens-and-food"
    ]);

    for (const [name, slug] of topics) {
        const finished = finishedTopics.has(slug);

        insertTopic.run(
            name,
            slug,
            finished ? 1 : 0,
            finished ? now - 37 * day : null,
            finished ? now - 30 * day : null
        );

        if (finished) {
            db.prepare(`
                UPDATE topics
                SET is_active = 1,
                    debate_starts_at = ?,
                    debate_ends_at = ?
                WHERE slug = ?
                AND (
                    is_active = 0
                    OR debate_starts_at IS NULL
                    OR debate_ends_at IS NULL
                )
            `).run(
                now - 37 * day,
                now - 30 * day,
                slug
            );
        }
    }

    const insertEntity = db.prepare(`
        INSERT INTO entities (
            name,
            abbreviation,
            minimum_votes
        )
        VALUES (?, ?, ?)
        ON CONFLICT(abbreviation) DO NOTHING
    `);

    for (const [name, abbreviation, votes] of entities) {
        insertEntity.run(
            name,
            abbreviation,
            minimumVotes ?? votes
        );

        if (minimumVotes !== null) {
            db.prepare(`
                UPDATE entities
                SET minimum_votes = ?
                WHERE abbreviation = ?
            `).run(
                minimumVotes,
                abbreviation
            );
        }
    }

    const deletePreviousProposal = db.prepare(`
        DELETE FROM proposals
        WHERE title = ?
        AND author_id = ?
    `);

    for (const title of previousProposals) {
        deletePreviousProposal.run(
            title,
            students[1]
        );
    }

    const deletePreviousMessage = db.prepare(`
        DELETE FROM debate_messages
        WHERE content = @content
        AND author_id = @authorId
        AND topic_id = @topicId
        AND NOT EXISTS (
            SELECT 1
            FROM debate_messages reply
            WHERE reply.parent_id = debate_messages.id
        )
    `);

    const wellBeingTopic = getTopicId(
        "Student Well-Being"
    );

    deletePreviousMessage.run({
        content: "The university should provide more psychological support appointments.",
        authorId: students[2],
        topicId: wellBeingTopic
    });

    deletePreviousMessage.run({
        content: "It would be helpful to have more activities focused on managing academic stress.",
        authorId: students[3],
        topicId: wellBeingTopic
    });

    const names = [
        ...new Set(
            [...proposals, ...messages]
                .map(item => item.author)
                .filter(name => name !== "Anonymous")
        )
    ];

    const authors = new Map();

    names.forEach((name, index) => {
        const studentIndex = index + 2;
        const userId = students[studentIndex];

        if (!userId) {
            throw new Error(
                "Not enough example student accounts."
            );
        }

        const existing = db.prepare(`
            SELECT name
            FROM users
            WHERE id = ?
        `).get(userId);

        const originalName = `Student ${studentIndex + 1}`;

        if (
            existing.name !== originalName &&
            existing.name !== name
        ) {
            throw new Error(
                `Account name has already been changed: ${existing.name}`
            );
        }

        db.prepare(`
            UPDATE users
            SET name = ?
            WHERE id = ?
        `).run(
            name,
            userId
        );

        authors.set(name, userId);
    });

    const anonymousAuthor = students[names.length + 2];

    function getAuthorId(name) {
        if (name === "Anonymous") {
            return anonymousAuthor;
        }

        const id = authors.get(name);

        if (!id) {
            throw new Error(`Unknown author: ${name}`);
        }

        return id;
    }

    const insertProposal = db.prepare(`
        INSERT INTO proposals (
            topic_id,
            author_id,
            title,
            description,
            anonymous,
            status,
            support_threshold,
            current_version,
            created_at,
            updated_at,
            support_deadline,
            voting_started_at,
            voting_deadline,
            quorum,
            reviewed_by,
            reviewed_at,
            rejection_reason,
            outcome_reason,
            closed_at
        )
        VALUES (
            @topic_id,
            @author_id,
            @title,
            @description,
            @anonymous,
            @status,
            @support_threshold,
            1,
            @created_at,
            @updated_at,
            @support_deadline,
            @voting_started_at,
            @voting_deadline,
            @quorum,
            @reviewed_by,
            @reviewed_at,
            @rejection_reason,
            @outcome_reason,
            @closed_at
        )
    `);

    const insertVersion = db.prepare(`
        INSERT INTO proposal_versions (
            proposal_id,
            version,
            title,
            description,
            edited_by,
            created_at
        )
        VALUES (?, 1, ?, ?, ?, ?)
    `);

    const insertSupport = db.prepare(`
        INSERT INTO proposal_supports (
            proposal_id,
            user_id,
            version,
            created_at
        )
        VALUES (?, ?, 1, ?)
    `);

    const insertVote = db.prepare(`
        INSERT INTO votes (
            proposal_id,
            user_id,
            vote,
            created_at
        )
        VALUES (?, ?, ?, ?)
    `);

    const insertProposalEntity = db.prepare(`
        INSERT INTO proposal_entities (
            proposal_id,
            entity_id
        )
        VALUES (?, ?)
    `);

    for (const item of proposals) {
        const authorId = getAuthorId(item.author);
        const topicId = getTopicId(item.topic);

        const supporters = students.filter(
            id => id !== authorId
        );

        const availableVoters = students.filter(
            id =>
                id !== authorId &&
                id !== students[0] &&
                id !== students[1]
        );

        const hasVoting = [
            "voting",
            "confirmed",
            "cancelled"
        ].includes(item.status);

        const isClosed = [
            "confirmed",
            "cancelled",
            "rejected"
        ].includes(item.status);

        let createdAt;
        let supportDeadline;
        let votingStart = null;
        let votingDeadline = null;
        let reviewedAt = null;
        let closedAt = null;
        let quorum = null;
        let rejectionReason = null;
        let outcomeReason = null;

        const selectedEntities = [];

        if (hasVoting) {
            const abbreviations = String(
                item.entities || "AAC"
            ).split(",").map(value => value.trim());

            for (const abbreviation of new Set(abbreviations)) {
                const entity = db.prepare(`
                    SELECT id, minimum_votes
                    FROM entities
                    WHERE abbreviation = ?
                `).get(abbreviation);

                if (!entity) {
                    throw new Error(
                        `Unknown entity: ${abbreviation}`
                    );
                }

                selectedEntities.push(entity);
            }

            quorum = Math.ceil(
                selectedEntities.reduce(
                    (sum, entity) =>
                        sum + entity.minimum_votes,
                    0
                ) / selectedEntities.length
            );
        }

        if (item.status === "support") {
            supportDeadline =
                now + getDeadlineDays(item.deadline) * day;

            createdAt = supportDeadline - 7 * day;

        } else if (item.status === "voting") {
            votingDeadline =
                now + getDeadlineDays(item.deadline) * day;

            votingStart = votingDeadline - 7 * day;

            createdAt = votingStart - 8 * day;

            supportDeadline = createdAt + 7 * day;

            reviewedAt = votingStart;

        } else if (hasVoting && isClosed) {
            closedAt = now - 2 * day;

            votingDeadline = closedAt;

            votingStart = votingDeadline - 7 * day;

            createdAt = votingStart - 8 * day;

            supportDeadline = createdAt + 7 * day;

            reviewedAt = votingStart;

        } else if (item.status === "rejected") {
            createdAt = now - 10 * day;

            supportDeadline = createdAt + 7 * day;

            reviewedAt = now - 2 * day;

            closedAt = reviewedAt;

            rejectionReason = getRejectionReason(
                item.big_description
            );

        } else {
            throw new Error(
                `Unknown proposal status: ${item.status}`
            );
        }

        const votes = scaleVotes(
            Number(item.votes_in_favor || 0),
            Number(item.votes_against || 0),
            availableVoters.length
        );

        if (item.status === "confirmed") {
            if (
                votes.yes + votes.no < quorum ||
                votes.yes <= votes.no
            ) {
                throw new Error(
                    `Invalid confirmed result: ${item.title}`
                );
            }

            outcomeReason =
                "The proposal was approved by the community.";
        }

        if (item.status === "cancelled") {
            if (votes.yes + votes.no < quorum) {
                outcomeReason =
                    "The minimum voting quorum was not reached.";

            } else if (votes.yes === votes.no) {
                outcomeReason =
                    "The vote ended in a tie.";

            } else if (votes.yes < votes.no) {
                outcomeReason =
                    "The majority voted against the proposal.";

            } else {
                throw new Error(
                    `Invalid cancelled result: ${item.title}`
                );
            }
        }

        const result = insertProposal.run({
            topic_id: topicId,
            author_id: authorId,
            title: item.title,
            description: item.big_description,
            anonymous: item.author === "Anonymous" ? 1 : 0,
            status: item.status,
            support_threshold: 50,
            created_at: createdAt,
            updated_at: closedAt ?? reviewedAt ?? createdAt,
            support_deadline: supportDeadline,
            voting_started_at: votingStart,
            voting_deadline: votingDeadline,
            quorum,
            reviewed_by: reviewedAt === null
                ? null
                : adminId,
            reviewed_at: reviewedAt,
            rejection_reason: rejectionReason,
            outcome_reason: outcomeReason,
            closed_at: closedAt
        });

        const proposalId = Number(
            result.lastInsertRowid
        );

        insertVersion.run(
            proposalId,
            item.title,
            item.big_description,
            authorId,
            createdAt
        );

        const supportCount = item.status === "support"
            ? Math.min(
                Number(item.supportes || 0),
                49
            )
            : 50;

        const selectedSupporters = item.status === "support"
            ? availableVoters.slice(0, supportCount)
            : supporters.slice(0, supportCount);

        for (const studentId of selectedSupporters) {
            insertSupport.run(
                proposalId,
                studentId,
                createdAt + 1
            );
        }

        for (const entity of selectedEntities) {
            insertProposalEntity.run(
                proposalId,
                entity.id
            );
        }

        if (hasVoting) {
            const voteTime = Math.min(
                now,
                votingStart + 1
            );

            for (
                let i = 0;
                i < votes.yes + votes.no;
                i++
            ) {
                insertVote.run(
                    proposalId,
                    availableVoters[i],
                    i < votes.yes ? "yes" : "no",
                    voteTime
                );
            }
        }
    }

    const workshopTopic = getTopicId(
        "Workshops and Skills"
    );

    const workshop = db.prepare(`
        SELECT debate_starts_at, debate_ends_at
        FROM topics
        WHERE id = ?
    `).get(workshopTopic);

    const messageTime = Math.min(
        now,
        workshop.debate_ends_at - 1
    );

    const insertMessage = db.prepare(`
        INSERT INTO debate_messages (
            topic_id,
            author_id,
            content,
            anonymous,
            created_at
        )
        VALUES (?, ?, ?, ?, ?)
    `);

    const insertLike = db.prepare(`
        INSERT INTO debate_likes (
            message_id,
            user_id,
            created_at
        )
        VALUES (?, ?, ?)
    `);

    const maximumLikes = Math.max(
        1,
        ...messages.map(message => Number(message.likes || 0))
    );

    for (const message of messages) {
        const authorId = getAuthorId(
            message.author
        );

        const result = insertMessage.run(
            workshopTopic,
            authorId,
            message.text,
            message.author === "Anonymous" ? 1 : 0,
            messageTime
        );

        const messageId = Number(
            result.lastInsertRowid
        );

        const availableUsers = students.filter(
            id =>
                id !== authorId &&
                id !== students[0] &&
                id !== students[1]
        );

        const likes = Math.round(
            Number(message.likes || 0) /
            maximumLikes *
            availableUsers.length
        );

        for (const studentId of availableUsers.slice(0, likes)) {
            insertLike.run(
                messageId,
                studentId,
                messageTime
            );
        }
    }

    db.prepare(`
        INSERT INTO seed_imports (
            name,
            imported_at
        )
        VALUES (?, ?)
    `).run(
        importKey,
        now
    );

    return true;
});

async function main() {
    try {
        const backupPath = path.join(
            __dirname,
            `backup-before-import-${Date.now()}.db`
        );

        await db.backup(backupPath);

        console.log(
            `Database backup created: ${backupPath}`
        );

        const imported = seed();

        if (!imported) {
            console.log(
                "Default values have already been imported."
            );

            return;
        }

        console.log(
            "Default values imported successfully."
        );

        console.log(
            `${proposals.length} proposals imported.`
        );

        console.log(
            `${messages.length} debate messages imported.`
        );

        console.log(
            "Existing accounts and passwords preserved."
        );

    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;

    } finally {
        db.close();
    }
}

main();