(() => {
    const parameters = new URLSearchParams(window.location.search);
    const id = Number(parameters.get("id"));
    const currentPage = window.location.pathname.split("/").pop();

    if (!Number.isSafeInteger(id) || id <= 0) {
        window.location.replace("/home_page.html");
        return;
    }

    const endpoint = `/api/votes/${id}`;

    const isVotingPage =
        currentPage === "accepted_proposal_page.html";

    const VOTING_INTERVAL = 5000;

    let currentData = null;
    let redirecting = false;
    let serverTime = 0;
    let synchronizedAt = 0;
    let nextPollAt = 0;
    let checkedDeadline = null;
    let timerText = null;
    let busy = false;
    let loading = false;
    let available = false;
    let revision = 0;
    let fullDescription = "";

    function getCurrentTime() {
        return serverTime + Math.floor(
            (performance.now() - synchronizedAt) / 1000
        );
    }

    function scheduleNextPoll() {
        nextPollAt = performance.now() + VOTING_INTERVAL;
    }

    function redirectTo(url) {
        if (redirecting) return;

        redirecting = true;
        window.location.replace(url);
    }

    function replaceElement(element) {
        if (!element) return null;

        const replacement = element.cloneNode(true);

        replacement.removeAttribute("onclick");
        element.replaceWith(replacement);

        return replacement;
    }

    const title = document.querySelector(".proposal-title");
    const authorName = document.querySelector(".author-row-details span:last-child");
    const authorInfo = document.querySelector(".author-info");
    const authorLabel = authorInfo?.querySelector("span");
    const topicName = document.querySelector(".topic-name");
    const descriptionBox = document.querySelector(".description-box");

    const metrics = document.querySelector(
        ".votes-count, #metricsContainer"
    );

    const proposalContainer = document.getElementById("proposalContainer");
    const cancelledSubtitle = document.getElementById("cancelledSubtitle");

    const voteButton = replaceElement(
        document.getElementById("openVotePopup")
    );

    const popupOverlay = replaceElement(
        document.getElementById("votePopupOverlay")
    );

    const closePopupButton = document.getElementById("closeVotePopup");
    const voteInFavor = document.getElementById("voteInFavor");
    const voteAgainst = document.getElementById("voteAgainst");

    const downloadButton = replaceElement(
        document.querySelector(".download-btn")
    );

    const logoButton = replaceElement(
        document.querySelector('[aria-label="Logo"]')
    );

    const accountButton = replaceElement(
        document.querySelector('[aria-label="Account"]')
    );

    const backButton = replaceElement(
        document.querySelector('[aria-label="Back"]')
    );

    let entitiesLabel = null;

    if (authorInfo) {
        entitiesLabel = document.createElement("span");
        authorInfo.appendChild(entitiesLabel);
    }

    if (authorLabel) {
        authorLabel.textContent = "Author:";
    }

    if (title) title.textContent = "Loading...";
    if (authorName) authorName.textContent = "";
    if (topicName) topicName.textContent = "";
    if (descriptionBox) descriptionBox.textContent = "";
    if (metrics) metrics.replaceChildren();
    if (cancelledSubtitle) cancelledSubtitle.textContent = "";
    if (voteButton) voteButton.disabled = true;
    if (downloadButton) downloadButton.disabled = true;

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

    function handleError(error) {
        if (error.status === 401) {
            redirectTo("/login.html");
            return;
        }

        if (error.status === 400 || error.status === 404) {
            redirectTo("/home_page.html");
            return;
        }

        alert(error.message);
    }

    function formatRemaining(seconds) {
        seconds = Math.max(0, Math.ceil(seconds));

        const days = Math.floor(seconds / 86400);
        const hours = Math.floor((seconds % 86400) / 3600);
        const minutes = Math.floor((seconds % 3600) / 60);
        const remainingSeconds = seconds % 60;

        if (days > 0) {
            return `${days}d ${hours}h`;
        }

        if (hours > 0) {
            return `${hours}h ${minutes}m`;
        }

        if (minutes > 0) {
            return `${minutes}m ${remainingSeconds}s`;
        }

        return `${remainingSeconds}s`;
    }

    function getCorrectPage(proposal) {
        switch (proposal.status) {
            case "support":
                return proposal.is_author
                    ? "/author_proposal/support_page_author.html"
                    : "/support_page.html";

            case "filtering":
                return proposal.is_author
                    ? "/author_proposal/waiting_for_approval_page.html"
                    : "/support_page.html";

            case "voting":
                return "/accepted_proposal_page.html";

            case "confirmed":
                return "/confirmed_proposal_page.html";

            case "cancelled":
            case "expired":
                return "/cancelled_proposal_page.html";

            case "rejected":
                return "/rejected_proposal_page.html";

            default:
                return "/home_page.html";
        }
    }

    function redirectIfNecessary(proposal) {
        const correctPage = getCorrectPage(proposal);

        if (window.location.pathname !== correctPage) {
            redirectTo(`${correctPage}?id=${id}`);

            return true;
        }

        return false;
    }

    function renderDescription() {
        if (!descriptionBox) return;

        descriptionBox.textContent = fullDescription;

        if (
            descriptionBox.scrollHeight <= descriptionBox.clientHeight &&
            descriptionBox.scrollWidth <= descriptionBox.clientWidth
        ) {
            return;
        }

        let low = 0;
        let high = fullDescription.length;
        let best = "";

        while (low <= high) {
            const middle = Math.floor((low + high) / 2);

            const candidate =
                fullDescription.slice(0, middle).trimEnd() + "...";

            descriptionBox.textContent = candidate;

            if (
                descriptionBox.scrollHeight <= descriptionBox.clientHeight &&
                descriptionBox.scrollWidth <= descriptionBox.clientWidth
            ) {
                best = candidate;
                low = middle + 1;
            } else {
                high = middle - 1;
            }
        }

        descriptionBox.textContent = best || "...";
    }

    if (descriptionBox) {
        descriptionBox.tabIndex = 0;

        descriptionBox.addEventListener("click", () => {
            if (fullDescription) {
                alert(fullDescription);
            }
        });

        descriptionBox.addEventListener("keydown", event => {
            if (
                event.key === "Enter" ||
                event.key === " "
            ) {
                event.preventDefault();

                if (fullDescription) {
                    alert(fullDescription);
                }
            }
        });
    }

    window.addEventListener("resize", renderDescription);

    function addMetric(value, label) {
        if (!metrics) return;

        if (metrics.childNodes.length > 0) {
            metrics.appendChild(
                document.createElement("br")
            );
        }

        const strong = document.createElement("strong");

        strong.textContent = String(value);

        metrics.appendChild(strong);

        metrics.appendChild(
            document.createTextNode(` ${label}`)
        );
    }

    function addMetricText(value) {
        if (!metrics) return;

        if (metrics.childNodes.length > 0) {
            metrics.appendChild(
                document.createElement("br")
            );
        }

        metrics.appendChild(
            document.createTextNode(value)
        );
    }

    function renderMetrics(proposal) {
        if (!metrics) return;

        metrics.replaceChildren();
        timerText = null;

        if (proposal.status === "expired") {
            addMetric(
                proposal.supports,
                "supports"
            );

            addMetricText(
                `Required: ${proposal.support_threshold}`
            );

            return;
        }

        addMetric(
            proposal.votes_in_favor,
            "votes in favor"
        );

        addMetric(
            proposal.votes_against,
            "votes against"
        );

        if (proposal.quorum !== null) {
            addMetricText(
                `Quorum: ${proposal.total_votes} / ${proposal.quorum}`
            );
        }

        if (proposal.status === "voting") {
            metrics.appendChild(
                document.createElement("br")
            );

            timerText = document.createTextNode("");

            metrics.appendChild(timerText);

            updateTimer();
        }
    }

    function updateTimer() {
        const proposal = currentData?.proposal;

        if (!timerText || proposal?.status !== "voting") return;

        const text = `Ends in ${formatRemaining(
            proposal.voting_deadline - getCurrentTime()
        )}`;

        if (timerText.data !== text) {
            timerText.data = text;
        }
    }

    function renderCancelled(proposal) {
        if (!cancelledSubtitle) return;

        if (proposal.status === "expired") {
            if (proposalContainer) {
                proposalContainer.dataset.cancelledPhase = "support";
            }

            cancelledSubtitle.textContent =
                "(didn't get enough supports)";

            return;
        }

        if (proposalContainer) {
            proposalContainer.dataset.cancelledPhase = "voting";
        }

        if (!proposal.quorum_reached) {
            cancelledSubtitle.textContent =
                "(didn't reach the required quorum)";

            return;
        }

        if (
            proposal.votes_in_favor ===
            proposal.votes_against
        ) {
            cancelledSubtitle.textContent =
                "(the voting ended in a tie)";

            return;
        }

        if (
            proposal.votes_in_favor <
            proposal.votes_against
        ) {
            cancelledSubtitle.textContent =
                "(didn't get enough votes in favor)";

            return;
        }

        cancelledSubtitle.textContent =
            proposal.outcome_reason ||
            "(the proposal was cancelled)";
    }

    function closePopup(restoreFocus = false) {
        if (!popupOverlay) return;

        const wasOpen =
            popupOverlay.classList.contains("active");

        popupOverlay.classList.remove("active");

        popupOverlay.setAttribute(
            "aria-hidden",
            "true"
        );

        if (
            wasOpen &&
            restoreFocus &&
            voteButton &&
            !voteButton.disabled
        ) {
            voteButton.focus();
        }
    }

    function openPopup() {
        if (
            !popupOverlay ||
            busy ||
            !available ||
            redirecting
        ) {
            return;
        }

        if (!currentData) return;

        const { proposal, viewer } = currentData;

        if (
            proposal.status !== "voting" ||
            getCurrentTime() >= proposal.voting_deadline ||
            proposal.user_vote !== null
        ) {
            return;
        }

        if (!viewer) {
            window.location.href = "/login.html";
            return;
        }

        if (viewer.role !== "student") {
            return;
        }

        popupOverlay.classList.add("active");

        popupOverlay.setAttribute(
            "aria-hidden",
            "false"
        );

        closePopupButton?.focus();
    }

    if (popupOverlay) {
        popupOverlay.setAttribute("aria-hidden", "true");
        popupOverlay.setAttribute("role", "dialog");
        popupOverlay.setAttribute("aria-modal", "true");
        popupOverlay.setAttribute("aria-label", "Vote on proposal");
    }

    if (closePopupButton) {
        closePopupButton.setAttribute(
            "aria-label",
            "Close voting popup"
        );
    }

    function updateControls() {
        if (downloadButton) {
            downloadButton.disabled =
                !available ||
                !currentData ||
                currentData.proposal.status !== "rejected" ||
                !currentData.proposal.rejection_reason;
        }

        if (!voteButton) return;

        voteButton.disabled = true;

        if (voteInFavor) voteInFavor.disabled = true;
        if (voteAgainst) voteAgainst.disabled = true;

        if (!currentData || !available || redirecting) {
            voteButton.textContent = "VOTE";
            closePopup();
            return;
        }

        const { proposal, viewer } = currentData;

        if (proposal.user_vote === "yes") {
            voteButton.textContent = "VOTED IN FAVOR";
            closePopup();
            return;
        }

        if (proposal.user_vote === "no") {
            voteButton.textContent = "VOTED AGAINST";
            closePopup();
            return;
        }

        if (
            proposal.status !== "voting" ||
            getCurrentTime() >= proposal.voting_deadline
        ) {
            voteButton.textContent = "VOTING CLOSED";
            closePopup();
            return;
        }

        if (viewer && viewer.role !== "student") {
            voteButton.textContent = "VOTING";
            closePopup();
            return;
        }

        voteButton.textContent = busy
            ? "VOTING..."
            : "VOTE";

        voteButton.disabled = busy;

        if (voteInFavor) {
            voteInFavor.disabled = busy;
        }

        if (voteAgainst) {
            voteAgainst.disabled = busy;
        }
    }

    function renderProposal(data) {
        const { proposal } = data;

        if (title) {
            title.textContent =
                proposal.title +
                (proposal.current_version > 1 ? " (Edited)" : "");
        }

        if (authorName) {
            authorName.textContent = proposal.author;
        }

        if (topicName) {
            topicName.textContent = proposal.topic;
        }

        if (entitiesLabel) {
            const entities = Array.isArray(proposal.entities)
                ? proposal.entities
                : [];

            entitiesLabel.textContent = entities.length
                ? `Entities: ${entities
                    .map(entity => entity.abbreviation)
                    .join(", ")}`
                : "";

            entitiesLabel.hidden = entities.length === 0;
        }

        const description = proposal.description || "";

        if (fullDescription !== description) {
            fullDescription = description;
            renderDescription();
        }

        renderMetrics(proposal);
        renderCancelled(proposal);
        updateControls();
    }

    function applyData(data) {
        if (redirecting) return;

        currentData = data;
        available = true;
        serverTime = data.now;
        synchronizedAt = performance.now();

        scheduleNextPoll();

        if (redirectIfNecessary(data.proposal)) {
            return;
        }

        renderProposal(data);
    }

    async function loadProposal() {
        if (
            loading ||
            busy ||
            document.hidden ||
            redirecting
        ) {
            return;
        }

        loading = true;

        const requestRevision = revision;

        try {
            const data = await request(endpoint);

            if (
                requestRevision !== revision ||
                busy ||
                redirecting
            ) {
                return;
            }

            applyData(data);

        } catch (error) {
            if (
                requestRevision !== revision ||
                redirecting
            ) {
                return;
            }

            available = false;
            updateControls();

            if (
                error.status === 400 ||
                error.status === 404 ||
                error.status === 401
            ) {
                handleError(error);
            } else {
                if (!currentData && title) {
                    title.textContent = "Unable to load proposal";
                }

                console.error(error);
            }
        } finally {
            loading = false;

            if (
                requestRevision === revision &&
                !redirecting
            ) {
                scheduleNextPoll();
            }
        }
    }

    function tick() {
        if (document.hidden || redirecting) return;

        updateTimer();

        if (busy) return;

        const proposal = currentData?.proposal;

        if (
            proposal?.status === "voting" &&
            getCurrentTime() >= proposal.voting_deadline
        ) {
            updateControls();

            if (
                !loading &&
                checkedDeadline !== proposal.voting_deadline
            ) {
                checkedDeadline = proposal.voting_deadline;
                loadProposal();
                return;
            }
        }

        if (
            !loading &&
            performance.now() >= nextPollAt
        ) {
            loadProposal();
        }
    }

    async function submitVote(vote) {
        if (
            busy ||
            !available ||
            !currentData ||
            redirecting
        ) {
            return;
        }

        if (vote !== "yes" && vote !== "no") {
            return;
        }

        const { proposal, viewer } = currentData;

        if (!viewer) {
            window.location.href = "/login.html";
            return;
        }

        if (
            viewer.role !== "student" ||
            proposal.status !== "voting" ||
            proposal.user_vote !== null ||
            getCurrentTime() >= proposal.voting_deadline
        ) {
            closePopup();
            loadProposal();
            return;
        }

        busy = true;
        revision++;

        updateControls();

        try {
            const data = await request(endpoint, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({ vote })
            });

            closePopup();

            applyData(data);

        } catch (error) {
            closePopup();

            available = false;
            nextPollAt = 0;

            handleError(error);

        } finally {
            busy = false;

            updateControls();

            if (!available && !redirecting) {
                loadProposal();
            }
        }
    }

    if (voteButton) {
        voteButton.addEventListener("click", openPopup);
    }

    if (closePopupButton) {
        closePopupButton.addEventListener("click", () => {
            if (!busy) closePopup(true);
        });
    }

    if (popupOverlay) {
        popupOverlay.addEventListener("click", event => {
            if (
                event.target === popupOverlay &&
                !busy
            ) {
                closePopup(true);
            }
        });
    }

    document.addEventListener("keydown", event => {
        if (
            event.key === "Escape" &&
            popupOverlay?.classList.contains("active") &&
            !busy
        ) {
            closePopup(true);
        }
    });

    if (voteInFavor) {
        voteInFavor.addEventListener("click", () => {
            submitVote("yes");
        });
    }

    if (voteAgainst) {
        voteAgainst.addEventListener("click", () => {
            submitVote("no");
        });
    }

    if (downloadButton) {
        downloadButton.addEventListener("click", () => {
            if (
                !available ||
                currentData?.proposal.status !== "rejected"
            ) {
                return;
            }

            window.location.href =
                `${endpoint}/justification`;
        });
    }

    if (logoButton) {
        logoButton.addEventListener("click", () => {
            window.location.href =
                currentData?.viewer?.role === "admin"
                    ? "/admin_aac/proposals_list_page.html"
                    : "/home_page.html";
        });
    }

    if (backButton) {
        backButton.addEventListener("click", () => {
            if (popupOverlay?.classList.contains("active")) {
                if (!busy) closePopup(true);
                return;
            }

            if (window.history.length > 1) {
                window.history.back();
            } else {
                window.location.href = "/home_page.html";
            }
        });
    }

    if (accountButton) {
        accountButton.addEventListener("click", async () => {
            if (busy) return;

            if (!currentData) {
                loadProposal();
                return;
            }

            if (!currentData.viewer) {
                window.location.href = "/login.html";
                return;
            }

            if (!confirm("Do you want to log out?")) {
                return;
            }

            busy = true;
            revision++;

            updateControls();

            try {
                await request("/api/auth/logout", {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({})
                });

                redirectTo("/login.html");

            } catch (error) {
                handleError(error);

            } finally {
                busy = false;
                updateControls();
                loadProposal();
            }
        });
    }

    document.addEventListener("visibilitychange", () => {
        if (!document.hidden) {
            loadProposal();
        }
    });

    window.addEventListener("pageshow", event => {
        if (event.persisted) loadProposal();
    });

    loadProposal();

    if (isVotingPage) {
        setInterval(tick, 1000);
    }
})();