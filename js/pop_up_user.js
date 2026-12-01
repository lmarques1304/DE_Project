(() => {
    if (document.getElementById("accountPopupOverlay")) {
        return;
    }

    const style = document.createElement("style");

    style.textContent = `
        #accountPopupOverlay {
            position: fixed;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background: rgba(0, 0, 0, 0.3);
            display: none;
            justify-content: flex-end;
            align-items: flex-start;
            z-index: 9999;
        }

        #accountPopupOverlay.active {
            display: flex;
        }

        #accountPopupOverlay .account-popup-card {
            box-sizing: border-box;
            width: calc(100% - 2rem);
            max-width: 380px;
            background: #ffffff;
            border-radius: 0.8rem;
            box-shadow: 0 0.5rem 1.5rem rgba(0, 0, 0, 0.15);
            padding: 1.5rem;
            display: flex;
            flex-direction: column;
            margin-top: 4.8rem;
            margin-right: max(1rem, calc((100vw - 410px) / 2 + 1rem));
            max-height: min(85vh, calc(100dvh - 5.8rem));
            position: relative;
            font-family: 'Inter', sans-serif;
            color: black;
        }

        #accountPopupOverlay .popup-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            margin-bottom: 1rem;
            flex-shrink: 0;
        }

        #accountPopupOverlay .popup-title {
            font-size: 1.4rem;
            font-weight: 700;
            color: black;
            text-transform: uppercase;
            margin: 0;
        }

        #accountPopupOverlay .popup-close-btn {
            background: none;
            border: none;
            font-size: 1.4rem;
            font-weight: 700;
            cursor: pointer;
            color: black;
        }

        #accountPopupOverlay .popup-scroll-content {
            flex: 1;
            min-height: 0;
            overflow-y: auto;
            display: flex;
            flex-direction: column;
            gap: 1.2rem;
            padding-right: 0.2rem;
            scrollbar-width: none;
            margin-bottom: 0.5rem;
        }

        #accountPopupOverlay .popup-scroll-content::-webkit-scrollbar {
            display: none;
        }

        #accountPopupOverlay .popup-section-title {
            font-size: 0.85rem;
            font-weight: 700;
            color: black;
            margin-bottom: 0.4rem;
            text-transform: uppercase;
        }

        #accountPopupOverlay .popup-proposal-list {
            display: flex;
            flex-direction: column;
            gap: 0.5rem;
        }

        #accountPopupOverlay .popup-proposal-card {
            box-sizing: border-box;
            width: 100%;
            background: #F4F4F4;
            border: none;
            border-radius: 0.5rem;
            padding: 0.75rem;
            display: flex;
            flex-direction: column;
            gap: 0.2rem;
            font-family: inherit;
            font-size: 0.8rem;
            text-align: left;
            cursor: pointer;
            color: black;
        }

        #accountPopupOverlay .popup-proposal-card.success {
            background: #C2E1B1;
        }

        #accountPopupOverlay .popup-proposal-card.danger {
            background: #FDA8A6;
        }

        #accountPopupOverlay .popup-proposal-title {
            font-weight: 600;
            color: black;
            overflow-wrap: anywhere;
        }

        #accountPopupOverlay .popup-proposal-footer {
            font-size: 0.7rem;
            color: #555555;
            display: flex;
            justify-content: space-between;
            align-items: flex-start;
            gap: 0.5rem;
        }

        #accountPopupOverlay .popup-proposal-footer span:last-child {
            text-align: right;
            white-space: pre-line;
        }

        #accountPopupOverlay .popup-proposal-card.muted .popup-proposal-title,
        #accountPopupOverlay .popup-proposal-card.muted .popup-proposal-footer {
            color: #888888;
        }

        #accountPopupOverlay .popup-empty {
            font-size: 0.75rem;
            color: #777777;
            padding: 0.4rem 0;
        }

        #accountPopupOverlay .logout-container {
            flex-shrink: 0;
            padding-top: 1rem;
            margin-top: 0.5rem;
            border-top: 2px solid black;
            background: white;
        }

        #accountPopupOverlay .logout-btn {
            background: #C05656;
            border: none;
            color: white;
            font-family: 'Inter', sans-serif;
            font-size: 1rem;
            font-weight: 600;
            padding: 0.6rem;
            border-radius: 0.4rem;
            cursor: pointer;
            text-align: center;
            width: 100%;
        }

        #accountPopupOverlay button:disabled {
            opacity: 0.6;
            cursor: default;
        }
    `;

    document.head.appendChild(style);

    const popupHtml = `
        <div class="account-popup-overlay" id="accountPopupOverlay"
            role="dialog"
            aria-modal="true"
            aria-labelledby="accountPopupTitle"
            aria-hidden="true">

            <div class="account-popup-card">
                <div class="popup-header">
                    <h2 class="popup-title" id="accountPopupTitle">
                        YOUR PROPOSALS
                    </h2>

                    <button class="popup-close-btn"
                        id="popupCloseBtn"
                        type="button"
                        aria-label="Close account popup">
                        &times;
                    </button>
                </div>

                <div class="popup-scroll-content"
                    id="accountPopupContent">
                </div>

                <div class="logout-container">
                    <button class="logout-btn"
                        id="accountLogoutBtn"
                        type="button">
                        LOG OUT
                    </button>
                </div>
            </div>
        </div>
    `;

    document.body.insertAdjacentHTML("beforeend", popupHtml);

    const overlay = document.getElementById("accountPopupOverlay");
    const popupTitle = document.getElementById("accountPopupTitle");
    const popupContent = document.getElementById("accountPopupContent");
    const closeButton = document.getElementById("popupCloseBtn");
    const logoutButton = document.getElementById("accountLogoutBtn");

    const sections = [
        {
            title: "TO SUPPORT",
            statuses: ["support"]
        },
        {
            title: "WAITING FOR APPROVAL BY AAC",
            statuses: ["filtering"]
        },
        {
            title: "ACCEPTED (ON VOTING...)",
            statuses: ["voting"]
        },
        {
            title: "CONFIRMED",
            statuses: ["confirmed"]
        },
        {
            title: "CANCELLED AND REJECTED",
            statuses: ["cancelled", "rejected", "expired"]
        }
    ];

    const PROPOSALS_INTERVAL = 5000;

    let currentProposals = [];
    let serverTime = 0;
    let synchronizedAt = 0;
    let nextPollAt = 0;
    let nextDeadline = null;
    let currentUser = null;
    let previousSignature = "";
    let loading = false;
    let loggingOut = false;
    let generation = 0;
    let accountTrigger = null;

    const cardFooters = new Map();

    function getCurrentTime() {
        return serverTime + Math.floor(
            (performance.now() - synchronizedAt) / 1000
        );
    }

    function getNextDeadline(proposals, now) {
        let nearest = null;

        for (const proposal of proposals) {
            const deadline = proposal.status === "support"
                ? proposal.support_deadline
                : proposal.status === "voting"
                    ? proposal.voting_deadline
                    : null;

            if (
                Number.isFinite(deadline) &&
                deadline > now &&
                (nearest === null || deadline < nearest)
            ) {
                nearest = deadline;
            }
        }

        return nearest;
    }

    function scheduleNextPoll() {
        nextPollAt = performance.now() + PROPOSALS_INTERVAL;
    }

    async function request(url, options = {}) {
        const response = await fetch(url, {
            credentials: "same-origin",
            cache: "no-store",
            ...options
        });

        const contentType =
            response.headers.get("content-type") || "";

        if (!contentType.includes("application/json")) {
            const error = new Error("Invalid server response.");
            error.status = response.status;
            throw error;
        }

        const data = await response.json();

        if (!response.ok) {
            const error = new Error(
                data.error || "Something went wrong."
            );

            error.status = response.status;
            throw error;
        }

        return data;
    }

    function isOpen() {
        return overlay.classList.contains("active");
    }

    function showMessage(message) {
        currentProposals = [];
        nextDeadline = null;
        previousSignature = "";
        cardFooters.clear();
        popupContent.replaceChildren();

        const element = document.createElement("div");

        element.className = "popup-empty";
        element.textContent = message;

        popupContent.appendChild(element);
    }

    function formatDate(timestamp) {
        if (!timestamp) return "";

        return new Date(timestamp * 1000).toLocaleDateString(
            "en-GB",
            {
                day: "numeric",
                month: "long",
                year: "numeric",
                timeZone: "Europe/Lisbon"
            }
        );
    }

    function formatDeadline(deadline, now) {
        if (!deadline) return "";

        const remaining = Math.max(0, deadline - now);

        if (remaining === 0) {
            return "Phase ended";
        }

        let duration;

        if (remaining < 60) {
            duration = `${remaining}s`;
        } else if (remaining < 3600) {
            const minutes = Math.floor(remaining / 60);
            const seconds = remaining % 60;

            duration = `${minutes}m ${seconds}s`;
        } else if (remaining < 86400) {
            const hours = Math.floor(remaining / 3600);
            const minutes = Math.floor((remaining % 3600) / 60);

            duration = `${hours}h ${minutes}m`;
        } else {
            const days = Math.floor(remaining / 86400);
            const hours = Math.floor((remaining % 86400) / 3600);

            duration = `${days}d ${hours}h`;
        }

        return `Ends in ${duration} - ${formatDate(deadline)}`;
    }

    function getProposalUrl(proposal) {
        const id = proposal.id;

        switch (proposal.status) {
            case "support":
                return `/author_proposal/support_page_author.html?id=${id}`;

            case "filtering":
                return `/author_proposal/waiting_for_approval_page.html?id=${id}`;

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

    function getProposalDetails(proposal, now) {
        const votes =
            `${proposal.votes_in_favor} votes in favor\n` +
            `${proposal.votes_against} votes against`;

        switch (proposal.status) {
            case "support":
                return {
                    date: formatDeadline(
                        proposal.support_deadline,
                        now
                    ),
                    metrics: `${proposal.supports} / ${proposal.support_threshold} supports`
                };

            case "filtering":
                return {
                    date: "Waiting for AAC approval",
                    metrics: `${proposal.supports} supports`
                };

            case "voting":
                return {
                    date: formatDeadline(
                        proposal.voting_deadline,
                        now
                    ),
                    metrics: votes
                };

            case "confirmed":
                return {
                    date: `Confirmed on ${formatDate(proposal.closed_at)}`,
                    metrics: votes
                };

            case "cancelled":
                return {
                    date: `Cancelled on ${formatDate(proposal.closed_at)}`,
                    metrics: votes
                };

            case "expired":
                return {
                    date: "Insufficient supports",
                    metrics: `${proposal.supports} / ${proposal.support_threshold} supports`
                };

            case "rejected":
                return {
                    date: `Rejected on ${formatDate(proposal.closed_at)}`,
                    metrics: ""
                };

            default:
                return {
                    date: "",
                    metrics: ""
                };
        }
    }

    function createProposalCard(proposal, now) {
        const card = document.createElement("button");

        card.type = "button";
        card.className = "popup-proposal-card";
        card.dataset.accountProposal = proposal.id;

        if (proposal.status === "confirmed") {
            card.classList.add("success");
        }

        if (proposal.status === "rejected") {
            card.classList.add("danger");
        }

        if (
            proposal.status === "cancelled" ||
            proposal.status === "expired"
        ) {
            card.classList.add("muted");
        }

        const title = document.createElement("span");

        title.className = "popup-proposal-title";

        title.textContent =
            proposal.title +
            (proposal.current_version > 1 ? " (Edited)" : "");

        const footer = document.createElement("span");

        footer.className = "popup-proposal-footer";

        const date = document.createElement("span");
        const metrics = document.createElement("span");

        const details = getProposalDetails(proposal, now);

        date.textContent = details.date;
        metrics.textContent = details.metrics;

        footer.append(date, metrics);
        card.append(title, footer);

        cardFooters.set(proposal.id, {
            date,
            metrics
        });

        card.addEventListener("click", () => {
            window.location.href = getProposalUrl(proposal);
        });

        return card;
    }

    function updateFooters(now) {
        currentProposals.forEach(proposal => {
            if (
                proposal.status !== "support" &&
                proposal.status !== "voting"
            ) {
                return;
            }

            const footer = cardFooters.get(proposal.id);

            if (!footer) return;

            const details = getProposalDetails(proposal, now);

            if (footer.date.textContent !== details.date) {
                footer.date.textContent = details.date;
            }
        });
    }

    function renderProposals(proposals, now) {
        const signature = JSON.stringify(proposals);

        if (signature === previousSignature) {
            updateFooters(now);
            return;
        }

        previousSignature = signature;

        const scrollPosition = popupContent.scrollTop;

        const focusedProposal =
            document.activeElement?.dataset.accountProposal;

        cardFooters.clear();
        popupContent.replaceChildren();

        sections.forEach(section => {
            const container = document.createElement("div");

            const heading = document.createElement("div");

            heading.className = "popup-section-title";
            heading.textContent = section.title;

            const list = document.createElement("div");

            list.className = "popup-proposal-list";

            const matchingProposals = proposals.filter(proposal => {
                return section.statuses.includes(proposal.status);
            });

            if (matchingProposals.length === 0) {
                const empty = document.createElement("div");

                empty.className = "popup-empty";
                empty.textContent = "No proposals";

                list.appendChild(empty);
            } else {
                matchingProposals.forEach(proposal => {
                    list.appendChild(
                        createProposalCard(proposal, now)
                    );
                });
            }

            container.append(heading, list);
            popupContent.appendChild(container);
        });

        if (focusedProposal) {
            popupContent.querySelector(
                `[data-account-proposal="${focusedProposal}"]`
            )?.focus({
                preventScroll: true
            });
        }

        popupContent.scrollTop = scrollPosition;
    }

    async function loadProposals() {
        if (
            !isOpen() ||
            loading ||
            loggingOut ||
            document.hidden ||
            currentUser?.role !== "student"
        ) {
            return;
        }

        loading = true;

        const currentGeneration = generation;

        try {
            const data = await request(
                "/api/author/my-proposals"
            );

            if (
                currentGeneration !== generation ||
                !isOpen() ||
                loggingOut
            ) {
                return;
            }

            currentProposals = data.proposals;
            serverTime = data.now;
            synchronizedAt = performance.now();
            nextDeadline = getNextDeadline(currentProposals, serverTime);

            renderProposals(currentProposals, getCurrentTime());

        } catch (error) {
            if (currentGeneration !== generation) return;

            if (error.status === 401) {
                window.location.replace("/login.html");
                return;
            }

            showMessage(error.message);

        } finally {
            if (currentGeneration === generation) {
                loading = false;
                scheduleNextPoll();
            }
        }
    }

    function tick() {
        if (
            !isOpen() ||
            loggingOut ||
            document.hidden ||
            currentUser?.role !== "student"
        ) {
            return;
        }

        const now = getCurrentTime();

        updateFooters(now);

        if (loading) return;

        if (nextDeadline !== null && now >= nextDeadline) {
            nextDeadline = null;
            loadProposals();
            return;
        }

        if (performance.now() >= nextPollAt) {
            loadProposals();
        }
    }

    async function openPopup(trigger) {
        if (isOpen() || loggingOut) return;

        generation++;

        const currentGeneration = generation;

        accountTrigger = trigger;
        currentUser = null;
        loading = false;
        previousSignature = "";

        popupTitle.textContent = "YOUR PROPOSALS";

        logoutButton.disabled = true;

        showMessage("Loading...");

        overlay.classList.add("active");
        overlay.setAttribute("aria-hidden", "false");

        closeButton.focus();

        try {
            const data = await request("/api/auth/me");

            if (
                currentGeneration !== generation ||
                !isOpen()
            ) {
                return;
            }

            if (!data.user) {
                window.location.href = "/login.html";
                return;
            }

            currentUser = data.user;
            logoutButton.disabled = false;

            if (currentUser.role === "admin") {
                popupTitle.textContent = "ACCOUNT";

                showMessage(
                    `Signed in as ${currentUser.name} (AAC)`
                );

                return;
            }

            await loadProposals();

        } catch (error) {
            if (currentGeneration !== generation) return;

            if (error.status === 401) {
                window.location.replace("/login.html");
                return;
            }

            showMessage(error.message);
        }
    }

    function closePopup(restoreFocus = true) {
        generation++;

        overlay.classList.remove("active");
        overlay.setAttribute("aria-hidden", "true");

        currentUser = null;
        currentProposals = [];
        nextDeadline = null;
        previousSignature = "";
        loading = false;

        cardFooters.clear();
        popupContent.replaceChildren();

        if (restoreFocus && accountTrigger?.isConnected) {
            accountTrigger.focus();
        }

        accountTrigger = null;
    }

    async function logout() {
        if (loggingOut || !currentUser) return;

        loggingOut = true;
        generation++;
        loading = false;

        logoutButton.disabled = true;
        closeButton.disabled = true;

        logoutButton.textContent = "LOGGING OUT...";

        try {
            await request("/api/auth/logout", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({})
            });

            closePopup(false);

            window.location.replace("/login.html");

        } catch (error) {
            if (error.status === 401) {
                window.location.replace("/login.html");
                return;
            }

            alert(error.message);

        } finally {
            loggingOut = false;
            nextPollAt = 0;

            logoutButton.disabled = false;
            closeButton.disabled = false;

            logoutButton.textContent = "LOG OUT";
        }
    }

    document.addEventListener("click", event => {
        if (!(event.target instanceof Element)) return;

        const trigger = event.target.closest(
            '[aria-label="Account"]'
        );

        if (!trigger) return;

        event.preventDefault();
        event.stopImmediatePropagation();

        openPopup(trigger);
    }, true);

    closeButton.addEventListener("click", () => {
        if (!loggingOut) {
            closePopup();
        }
    });

    overlay.addEventListener("click", event => {
        if (
            event.target === overlay &&
            !loggingOut
        ) {
            closePopup();
        }
    });

    logoutButton.addEventListener("click", logout);

    document.addEventListener("keydown", event => {
        if (!isOpen()) return;

        if (event.key === "Escape") {
            event.preventDefault();
            event.stopImmediatePropagation();

            if (!loggingOut) {
                closePopup();
            }

            return;
        }

        if (event.key === "Tab") {
            const buttons = Array.from(
                overlay.querySelectorAll("button:not(:disabled)")
            );

            if (!buttons.length) {
                event.preventDefault();
                return;
            }

            const first = buttons[0];
            const last = buttons[buttons.length - 1];

            if (!overlay.contains(document.activeElement)) {
                event.preventDefault();
                first.focus();
            } else if (
                event.shiftKey &&
                document.activeElement === first
            ) {
                event.preventDefault();
                last.focus();
            } else if (
                !event.shiftKey &&
                document.activeElement === last
            ) {
                event.preventDefault();
                first.focus();
            }
        }
    }, true);

    document.addEventListener("visibilitychange", () => {
        if (!document.hidden) {
            loadProposals();
        }
    });

    window.addEventListener("pagehide", () => {
        closePopup(false);
    });

    setInterval(tick, 1000);
})();