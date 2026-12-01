(() => {
    if (typeof window.loadHomePageData === "function") {
        document.removeEventListener(
            "DOMContentLoaded",
            window.loadHomePageData
        );
    }

    const lockIcon = document.querySelector(".lock-icon").cloneNode(true);

    const topicSlugs = [
        "workshops-and-skills",
        "study-spaces",
        "canteens-and-food",
        "sports-and-culture",
        "academic-life",
        "student-well-being",
        "events-and-traditions",
        "campus-mobility"
    ];

    const topicButtons = Array.from(
        document.querySelectorAll(".topic-btn")
    ).map((original, index) => {
        const button = original.cloneNode(true);

        button.removeAttribute("onclick");
        original.replaceWith(button);

        button.disabled = true;
        button.dataset.topic = topicSlugs[index];

        button.addEventListener("click", () => {
            if (button.disabled) return;

            const page = button.dataset.phase === "finished"
                ? "debate_page2.html"
                : "debate_page.html";

            window.location.href =
                `/${page}?topic=${encodeURIComponent(button.dataset.topic)}`;
        });

        return button;
    });

    let currentData = null;
    let loading = false;
    let checkingNotifications = false;
    let previousSignature = "";
    let serverTime = 0;
    let synchronizedAt = 0;
    let nextDeadline = null;

    const HOME_INTERVAL = 5000;
    const NOTIFICATION_INTERVAL = 10000;

    function getCurrentTime() {
        return serverTime + Math.floor(
            (performance.now() - synchronizedAt) / 1000
        );
    }

    function getNextDeadline(data) {
        const deadlines = [];

        for (const topic of data.topics) {
            if (!topic.is_active) continue;

            if (
                topic.debate_starts_at === null ||
                topic.debate_ends_at === null
            ) {
                continue;
            }

            deadlines.push(
                topic.debate_starts_at,
                topic.debate_ends_at
            );
        }

        for (const proposal of data.proposals) {
            if (proposal.status === "support") {
                deadlines.push(proposal.support_deadline);
            }

            if (proposal.status === "voting") {
                deadlines.push(proposal.voting_deadline);
            }
        }

        return deadlines.reduce((nearest, deadline) => {
            if (
                Number.isFinite(deadline) &&
                deadline > data.now &&
                (nearest === null || deadline < nearest)
            ) {
                return deadline;
            }

            return nearest;
        }, null);
    }

    async function request(url, options = {}) {
        const response = await fetch(url, {
            credentials: "same-origin",
            cache: "no-store",
            ...options
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(
                data.error || "Something went wrong."
            );
        }

        return data;
    }

    function formatDeadline(deadline, now) {
        if (!deadline) return "";

        const remaining = Math.max(0, deadline - now);

        if (remaining === 0) {
            return "Phase ended";
        }

        if (remaining < 60) {
            return `Ends in ${remaining}s`;
        }

        if (remaining < 3600) {
            const minutes = Math.floor(remaining / 60);
            const seconds = remaining % 60;

            return `Ends in ${minutes}m ${seconds}s`;
        }

        if (remaining < 86400) {
            return `Ends in ${Math.ceil(remaining / 3600)} hours`;
        }

        return `Ends in ${Math.ceil(remaining / 86400)} days`;
    }

    function updateTopics(topics, now) {
        topicButtons.forEach(button => {
            const topic = topics.find(item => {
                return item.slug === button.dataset.topic;
            });

            const locked =
                !topic ||
                !topic.is_active ||
                topic.debate_starts_at === null ||
                topic.debate_ends_at === null ||
                topic.debate_starts_at > now;

            button.disabled = locked;
            button.classList.toggle("locked", locked);

            const existingIcon = button.querySelector(".lock-icon");

            if (locked && !existingIcon) {
                button.appendChild(lockIcon.cloneNode(true));
            }

            if (!locked && existingIcon) {
                existingIcon.remove();
            }

            if (topic && !locked) {
                button.dataset.phase = topic.debate_ends_at > now
                    ? "active"
                    : "finished";

                button.title = button.dataset.phase === "active"
                    ? formatDeadline(topic.debate_ends_at, now)
                    : "Debate finished";
            } else {
                delete button.dataset.phase;
                button.removeAttribute("title");
            }
        });
    }

    function getProposalUrl(proposal) {
        const id = proposal.id;

        switch (proposal.status) {
            case "support":
                return proposal.is_author
                    ? `/author_proposal/support_page_author.html?id=${id}`
                    : `/support_page.html?id=${id}`;

            case "filtering":
                return proposal.is_author
                    ? `/author_proposal/waiting_for_approval_page.html?id=${id}`
                    : `/support_page.html?id=${id}`;

            case "voting":
                return `/accepted_proposal_page.html?id=${id}`;

            case "confirmed":
                return `/confirmed_proposal_page.html?id=${id}`;

            case "cancelled":
            case "expired":
                return `/cancelled_proposal_page.html?id=${id}`;

            case "rejected":
                return `/rejected_proposal_page.html?id=${id}`;

            default:
                return "/home_page.html";
        }
    }

    function getFooter(proposal, now) {
        switch (proposal.status) {
            case "support":
                return formatDeadline(
                    proposal.support_deadline,
                    now
                );

            case "filtering":
                return "Waiting for AAC approval";

            case "voting":
                return formatDeadline(
                    proposal.voting_deadline,
                    now
                );

            case "confirmed":
                return "Confirmed";

            case "cancelled":
                return "Cancelled";

            case "rejected":
                return "Rejected";

            case "expired":
                return "Expired - insufficient supports";

            default:
                return "";
        }
    }

    function createCard(proposal, now) {
        const card = document.createElement("button");

        card.type = "button";
        card.className = "card";
        card.dataset.proposalId = proposal.id;

        if (
            proposal.status === "support" ||
            proposal.status === "filtering"
        ) {
            card.classList.add("bordered");
        }

        if (proposal.status === "confirmed") {
            card.classList.add("success");
        }

        if (proposal.status === "rejected") {
            card.classList.add("danger");
        }

        const content = document.createElement("div");

        const title = document.createElement("div");
        title.className = "card-title";
        title.textContent = proposal.title;

        if (proposal.current_version > 1) {
            title.textContent += " (Edited)";
        }

        const description = document.createElement("div");
        description.className = "card-desc";

        description.textContent =
            proposal.description.length > 100
                ? proposal.description.slice(0, 100) + "..."
                : proposal.description;

        if (
            proposal.status === "cancelled" ||
            proposal.status === "expired"
        ) {
            title.classList.add("muted");
            description.classList.add("muted");
        }

        const footer = document.createElement("div");
        footer.className = "card-footer";
        footer.textContent = getFooter(proposal, now);

        content.append(title, description);
        card.append(content, footer);

        card.addEventListener("click", () => {
            window.location.href = getProposalUrl(proposal);
        });

        return card;
    }

    function populateCarousel(id, proposals, now) {
        const container = document.getElementById(id);
        const scrollPosition = container.scrollLeft;

        container.replaceChildren();

        if (!proposals.length) {
            const placeholder = document.createElement("div");

            placeholder.className = "card placeholder";
            placeholder.textContent = "No current proposals";

            container.appendChild(placeholder);
        } else {
            proposals.forEach(proposal => {
                container.appendChild(
                    createCard(proposal, now)
                );
            });
        }

        container.scrollLeft = scrollPosition;
    }

    function renderProposals(data) {
        const signature = JSON.stringify(data.proposals);

        if (signature !== previousSignature) {
            previousSignature = signature;

            populateCarousel(
                "support-carousel",
                data.proposals.filter(proposal => {
                    return (
                        proposal.status === "support" ||
                        proposal.status === "filtering"
                    );
                }),
                data.now
            );

            populateCarousel(
                "accepted-carousel",
                data.proposals.filter(proposal => {
                    return proposal.status === "voting";
                }),
                data.now
            );

            populateCarousel(
                "confirmed-carousel",
                data.proposals.filter(proposal => {
                    return proposal.status === "confirmed";
                }),
                data.now
            );

            populateCarousel(
                "cancelled-carousel",
                data.proposals.filter(proposal => {
                    return [
                        "cancelled",
                        "rejected",
                        "expired"
                    ].includes(proposal.status);
                }),
                data.now
            );
        }

        updateFooters(data.now);
    }

    function updateFooters(now) {
        if (!currentData) return;

        const proposals = new Map(
            currentData.proposals.map(proposal => [
                proposal.id,
                proposal
            ])
        );

        document.querySelectorAll(
            ".card[data-proposal-id]"
        ).forEach(card => {
            const proposal = proposals.get(
                Number(card.dataset.proposalId)
            );

            const footer = card.querySelector(".card-footer");

            if (proposal && footer) {
                const text = getFooter(proposal, now);

                if (footer.textContent !== text) {
                    footer.textContent = text;
                }
            }
        });
    }

    function updateTimers() {
        if (!currentData || document.hidden) return;

        const now = getCurrentTime();

        updateTopics(currentData.topics, now);
        updateFooters(now);

        if (
            !loading &&
            nextDeadline !== null &&
            now >= nextDeadline
        ) {
            nextDeadline = null;
            loadHome();
        }
    }

    async function checkNotifications() {
        if (
            checkingNotifications ||
            !currentData ||
            !currentData.viewer ||
            currentData.viewer.role !== "student" ||
            document.hidden
        ) {
            return;
        }

        checkingNotifications = true;

        try {
            const data = await request(
                "/api/author/notifications"
            );

            if (
                document.hidden ||
                currentData?.viewer?.role !== "student"
            ) {
                return;
            }

            const notification = data.notifications[0];

            if (!notification) return;

            const openProposal = confirm(
                `${notification.message}\n\nDo you want to open the proposal?`
            );

            await request(
                `/api/author/notifications/${notification.id}/read`,
                {
                    method: "PUT",
                    headers: {
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({})
                }
            );

            if (
                openProposal &&
                notification.proposal_id
            ) {
                const data = await request(
                    `/api/proposals/${notification.proposal_id}`
                );

                window.location.href = getProposalUrl(
                    data.proposal
                );
            }

        } catch (error) {
            console.error(error);
        } finally {
            checkingNotifications = false;
        }
    }

    async function loadHome() {
        if (loading || document.hidden) return;

        loading = true;

        try {
            currentData = await request("/api/home");

            serverTime = currentData.now;
            synchronizedAt = performance.now();
            nextDeadline = getNextDeadline(currentData);

            updateTopics(
                currentData.topics,
                currentData.now
            );

            renderProposals(currentData);

        } catch (error) {
            console.error(error);
        } finally {
            loading = false;
        }
    }

    function replaceButton(selector) {
        const original = document.querySelector(selector);
        const button = original.cloneNode(true);

        button.removeAttribute("onclick");
        original.replaceWith(button);

        return button;
    }

    const logoButton = replaceButton(
        '.header-btn[aria-label="Logo"]'
    );

    const accountButton = replaceButton(
        '.header-btn[aria-label="Account"]'
    );

    logoButton.addEventListener("click", () => {
        window.location.href = currentData?.viewer?.role === "admin"
            ? "/admin_aac/proposals_list_page.html"
            : "/home_page.html";
    });

    accountButton.addEventListener("click", async () => {
        try {
            const data = await request("/api/auth/me");

            if (!data.user) {
                window.location.href = "/login.html";
                return;
            }

            const logout = confirm(
                `Signed in as ${data.user.name} (${data.user.role}).\n\nDo you want to log out?`
            );

            if (!logout) return;

            await request("/api/auth/logout", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({})
            });

            window.location.href = "/login.html";

        } catch (error) {
            alert(error.message);
        }
    });

    loadHome().then(checkNotifications);

    setInterval(updateTimers, 1000);
    setInterval(loadHome, HOME_INTERVAL);
    setInterval(checkNotifications, NOTIFICATION_INTERVAL);

    document.addEventListener(
        "visibilitychange",
        async () => {
            if (!document.hidden) {
                await loadHome();
                await checkNotifications();
            }
        }
    );

    window.addEventListener("pageshow", event => {
        if (event.persisted) {
            loadHome().then(checkNotifications);
        }
    });
})();