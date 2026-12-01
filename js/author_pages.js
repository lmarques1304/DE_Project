(() => {
    const parameters = new URLSearchParams(window.location.search);
    const id = Number(parameters.get("id"));

    if (!Number.isSafeInteger(id) || id <= 0) {
        window.location.replace("/home_page.html");
        return;
    }

    const page = window.location.pathname.split("/").pop();
    const endpoint = `/api/proposals/${id}`;
    const authorEndpoint = `/api/author/${id}`;

    const SUPPORT_INTERVAL = 5000;
    const FILTERING_INTERVAL = 10000;

    let currentData = null;
    let busy = false;
    let revision = 0;
    let redirecting = false;
    let serverTime = 0;
    let synchronizedAt = 0;

    function getCurrentTime() {
        return serverTime + Math.floor(
            (performance.now() - synchronizedAt) / 1000
        );
    }

    async function request(url, options = {}) {
        const response = await fetch(url, {
            credentials: "same-origin",
            cache: "no-store",
            ...options
        });

        const contentType = response.headers.get("content-type") || "";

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

    function replaceButton(selector) {
        const original = document.querySelector(selector);

        if (!original) return null;

        const replacement = original.cloneNode(true);
        replacement.removeAttribute("onclick");
        original.replaceWith(replacement);

        return replacement;
    }

    function setText(selector, value) {
        const element = document.querySelector(selector);

        if (element && element.textContent !== value) {
            element.textContent = value;
        }
    }

    function authorPage(name) {
        return `/author_proposal/${name}?id=${id}`;
    }

    function destination(status) {
        const pages = {
            support: "/author_proposal/support_page_author.html",
            filtering: "/author_proposal/waiting_for_approval_page.html",
            expired: "/cancelled_proposal_page.html",
            voting: "/accepted_proposal_page.html",
            confirmed: "/confirmed_proposal_page.html",
            cancelled: "/cancelled_proposal_page.html",
            rejected: "/rejected_proposal_page.html"
        };

        return pages[status]
            ? `${pages[status]}?id=${id}`
            : "/home_page.html";
    }

    function redirectTo(url) {
        if (redirecting) return;

        redirecting = true;
        window.location.replace(url);
    }

    function handleError(error) {
        if (error.status === 401) {
            redirectTo("/login.html");
            return;
        }

        alert(error.message);

        if (error.status === 404) {
            redirectTo("/home_page.html");
        }
    }

    async function loadProposal(expectedRevision = revision) {
        const data = await request(endpoint);

        if (expectedRevision !== revision || redirecting) {
            return null;
        }

        if (!data.viewer) {
            redirectTo("/login.html");
            return null;
        }

        if (!data.proposal.is_author) {
            redirectTo(`/support_page.html?id=${id}`);
            return null;
        }

        currentData = data;
        serverTime = data.now;
        synchronizedAt = performance.now();

        return data.proposal;
    }

    async function showHistory() {
        try {
            const data = await request(`${authorEndpoint}/versions`);

            const history = data.versions.map(version => {
                const date = new Date(
                    version.created_at * 1000
                ).toLocaleString("en-GB");

                return [
                    `VERSION ${version.version}`,
                    date,
                    version.title,
                    version.description
                ].join("\n");
            }).join("\n\n--------------------\n\n");

            alert(history || "No version history available.");

        } catch (error) {
            handleError(error);
        }
    }

    function updateTimer() {
        const proposal = currentData?.proposal;
        const timer = document.querySelector("[data-support-timer]");

        if (!timer || proposal?.status !== "support") return;

        const remaining = Math.max(
            0,
            proposal.support_deadline - getCurrentTime()
        );

        const days = Math.floor(remaining / 86400);
        const hours = Math.floor((remaining % 86400) / 3600);
        const minutes = Math.floor((remaining % 3600) / 60);
        const seconds = remaining % 60;

        const text = days > 0
            ? `Ends in ${days}d ${hours}h`
            : hours > 0
                ? `Ends in ${hours}h ${minutes}m`
                : minutes > 0
                    ? `Ends in ${minutes}m ${seconds}s`
                    : `Ends in ${seconds}s`;

        if (timer.textContent !== text) {
            timer.textContent = text;
        }
    }

    function renderMetadata(proposal) {
        const title = document.querySelector(
            page === "waiting_for_approval_page.html"
                ? ".proposal-title"
                : ".proposal-title, .theme-title"
        );

        if (title) {
            title.textContent = proposal.title;

            if (proposal.current_version > 1) {
                title.textContent += " (Edited)";
                title.title = "Click to view version history";
                title.tabIndex = 0;
                title.setAttribute("role", "button");
                title.onclick = showHistory;

                title.onkeydown = event => {
                    if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        showHistory();
                    }
                };
            } else {
                title.removeAttribute("title");
                title.removeAttribute("tabindex");
                title.removeAttribute("role");
                title.onclick = null;
                title.onkeydown = null;
            }
        }

        const authorName = document.querySelector(
            ".author-row-details span:last-child"
        ) || document.querySelector(
            ".author-info span:last-child"
        );

        if (authorName) {
            authorName.textContent = proposal.author;
        }

        setText(".topic-name", proposal.topic);

        setText(
            ".supports-count strong",
            `${proposal.supports} / ${proposal.support_threshold}`
        );

        const supportsCount = document.querySelector(".supports-count");

        if (supportsCount && proposal.status === "support") {
            let timer = supportsCount.querySelector("[data-support-timer]");

            if (!timer) {
                timer = document.createElement("span");
                timer.dataset.supportTimer = "";

                supportsCount.append(
                    document.createElement("br"),
                    timer
                );
            }

            updateTimer();
        }
    }

    function setupHeader() {
        const logo = document.querySelector(
            '.header-btn[aria-label="Logo"], .header-logo'
        );

        const account = replaceButton(
            '.header-btn[aria-label="Account"]'
        );

        if (logo) {
            logo.addEventListener("click", () => {
                window.location.href = "/home_page.html";
            });
        }

        if (account) {
            account.addEventListener("click", async () => {
                if (busy || redirecting) return;

                try {
                    const data = await request("/api/auth/me");

                    if (!data.user) {
                        redirectTo("/login.html");
                        return;
                    }

                    const logout = confirm(
                        `Signed in as ${data.user.name}.\n\nDo you want to log out?`
                    );

                    if (!logout) return;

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
                }
            });
        }
    }

    function startPolling(callback, interval = SUPPORT_INTERVAL, immediate = true) {
        let loading = false;
        let nextPollAt = performance.now() + interval;
        let checkedDeadline = null;

        async function refresh() {
            if (busy || loading || document.hidden || redirecting) return;

            loading = true;
            const expectedRevision = revision;

            try {
                await callback(expectedRevision);

            } catch (error) {
                if (expectedRevision !== revision || redirecting) return;

                console.error(error);

                if (error.status === 401 || error.status === 404) {
                    handleError(error);
                }

            } finally {
                loading = false;
                nextPollAt = performance.now() + interval;
            }
        }

        function tick() {
            if (document.hidden || redirecting) return;

            updateTimer();

            if (busy || loading) return;

            const proposal = currentData?.proposal;

            if (
                proposal?.status === "support" &&
                Number.isFinite(proposal.support_deadline) &&
                getCurrentTime() >= proposal.support_deadline &&
                checkedDeadline !== proposal.support_deadline
            ) {
                checkedDeadline = proposal.support_deadline;
                refresh();
                return;
            }

            if (performance.now() >= nextPollAt) {
                refresh();
            }
        }

        if (immediate) refresh();

        setInterval(tick, 1000);

        document.addEventListener("visibilitychange", () => {
            if (!document.hidden) refresh();
        });

        window.addEventListener("pageshow", event => {
            if (event.persisted) refresh();
        });
    }

    function initializeSupportPage() {
        const commentsButton = replaceButton("#commentsBtn");
        const changeButton = replaceButton("#changeProposalBtn");
        const description = document.querySelector(".description-box");

        commentsButton.disabled = true;
        changeButton.disabled = true;

        commentsButton.addEventListener("click", () => {
            if (redirecting) return;
            window.location.href = authorPage("comment_page_author.html");
        });

        changeButton.addEventListener("click", () => {
            if (redirecting) return;
            window.location.href = authorPage("change_proposal_page.html");
        });

        let previousDescription = null;

        function renderDescription(text) {
            description.textContent = text;

            function overflows() {
                return (
                    description.scrollHeight > description.clientHeight ||
                    description.scrollWidth > description.clientWidth
                );
            }

            if (overflows()) {
                let low = 0;
                let high = text.length;

                while (low < high) {
                    const middle = Math.ceil((low + high) / 2);
                    description.textContent = text.slice(0, middle) + "...";

                    if (overflows()) {
                        high = middle - 1;
                    } else {
                        low = middle;
                    }
                }

                description.textContent = text.slice(0, low) + "...";
                description.title = "Click to read the full description";
                description.onclick = () => alert(text);
                description.tabIndex = 0;
                description.setAttribute("role", "button");

                description.onkeydown = event => {
                    if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        alert(text);
                    }
                };

            } else {
                description.removeAttribute("title");
                description.removeAttribute("role");
                description.removeAttribute("tabindex");
                description.onclick = null;
                description.onkeydown = null;
            }
        }

        startPolling(async expectedRevision => {
            const proposal = await loadProposal(expectedRevision);

            if (!proposal) return;

            if (proposal.status !== "support") {
                redirectTo(destination(proposal.status));
                return;
            }

            renderMetadata(proposal);

            if (previousDescription !== proposal.description) {
                previousDescription = proposal.description;
                renderDescription(proposal.description);
            }

            commentsButton.disabled = false;
            changeButton.disabled = false;
        });
    }

    async function initializeChangePage() {
        const titleInput = document.getElementById("proposal-title");
        const descriptionInput = document.getElementById("proposal-desc");
        const toggleButtons = document.querySelectorAll(".toggle-btn");
        const updateButton = replaceButton(".update-btn");
        const cancelButton = replaceButton(".cancel-btn");

        let ready = false;
        let expectedVersion = null;

        titleInput.maxLength = 120;
        descriptionInput.maxLength = 3000;

        function updateControls() {
            const disabled = busy || !ready || redirecting;

            titleInput.disabled = disabled;
            descriptionInput.disabled = disabled;
            updateButton.disabled = disabled;
            cancelButton.disabled = busy || redirecting;

            toggleButtons.forEach(button => {
                button.disabled = disabled;
            });
        }

        updateControls();

        cancelButton.addEventListener("click", () => {
            if (busy || redirecting) return;
            redirectTo(authorPage("support_page_author.html"));
        });

        try {
            const proposal = await loadProposal();

            if (!proposal) return;

            if (proposal.status !== "support") {
                redirectTo(destination(proposal.status));
                return;
            }

            titleInput.value = proposal.title;
            descriptionInput.value = proposal.description;

            toggleButtons[0].classList.toggle(
                "active",
                Boolean(proposal.anonymous)
            );

            toggleButtons[1].classList.toggle(
                "active",
                !Boolean(proposal.anonymous)
            );

            expectedVersion = proposal.current_version;
            ready = true;
            updateControls();

        } catch (error) {
            handleError(error);
            return;
        }

        updateButton.addEventListener("click", async () => {
            if (busy || !ready || redirecting) return;

            const title = titleInput.value.trim();
            const description = descriptionInput.value.trim();
            const anonymous = toggleButtons[0].classList.contains("active");

            if (title.length < 5 || title.length > 120) {
                alert("The title must contain between 5 and 120 characters.");
                return;
            }

            if (description.length < 20 || description.length > 3000) {
                alert("The description must contain between 20 and 3000 characters.");
                return;
            }

            busy = true;
            revision++;
            updateControls();

            try {
                const data = await request(authorEndpoint, {
                    method: "PATCH",
                    headers: {
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        title,
                        description,
                        anonymous,
                        expectedVersion
                    })
                });

                alert(data.message);
                redirectTo(authorPage("support_page_author.html"));

            } catch (error) {
                handleError(error);

                if (error.status === 403 && !redirecting) {
                    try {
                        const proposal = await loadProposal();

                        if (proposal && proposal.status !== "support") {
                            redirectTo(destination(proposal.status));
                        }
                    } catch (refreshError) {
                        console.error(refreshError);
                    }
                }

            } finally {
                busy = false;
                updateControls();
            }
        });

        startPolling(async expectedRevision => {
            const proposal = await loadProposal(expectedRevision);

            if (!proposal) return;

            if (proposal.status !== "support") {
                alert("The support phase has ended.");
                redirectTo(destination(proposal.status));
            }
        }, SUPPORT_INTERVAL, false);
    }

    function initializeCommentsPage() {
        if (typeof window.loadDebateData === "function") {
            document.removeEventListener(
                "DOMContentLoaded",
                window.loadDebateData
            );
        }

        const messagesList = document.getElementById("debateMessagesList");
        const mostLikedList = document.getElementById("mostLikedMessagesList");

        let previousSignature = "";

        function createCard(comment) {
            const article = document.createElement("article");
            article.className = "message-card";

            const header = document.createElement("div");
            header.className = "message-header";

            const userInfo = document.createElement("div");
            userInfo.className = "user-info";

            const avatar = document.createElement("div");
            avatar.className = "avatar";

            const username = document.createElement("span");
            username.className = "username";
            username.textContent = comment.author;

            userInfo.append(avatar, username);

            const likes = document.createElement("div");
            likes.className = "likes";

            const count = document.createElement("span");
            count.className = "like-count";
            count.textContent = comment.likes;

            const heart = document.createElement("img");
            heart.className = "heart";
            heart.src = "/heart_black.svg";
            heart.alt = "Likes";

            likes.append(count, heart);
            header.append(userInfo, likes);

            const body = document.createElement("div");
            body.className = "message-body";
            body.textContent = comment.content;

            article.append(header, body);

            return article;
        }

        function renderList(container, comments, emptyText) {
            const scrollPosition = container.scrollTop;
            container.replaceChildren();

            if (!comments.length) {
                const empty = document.createElement("p");
                empty.textContent = emptyText;
                container.appendChild(empty);
            } else {
                comments.forEach(comment => {
                    container.appendChild(createCard(comment));
                });
            }

            container.scrollTop = scrollPosition;
        }

        startPolling(async expectedRevision => {
            const proposal = await loadProposal(expectedRevision);

            if (!proposal) return;

            if (proposal.status !== "support") {
                redirectTo(destination(proposal.status));
                return;
            }

            renderMetadata(proposal);

            const data = await request(`/api/comments/${id}`);

            if (expectedRevision !== revision || redirecting) return;

            const signature = JSON.stringify(data.comments);

            if (signature === previousSignature) return;

            previousSignature = signature;

            renderList(messagesList, data.comments, "No comments yet.");

            const mostLiked = [...data.comments]
                .filter(comment => comment.likes > 0)
                .sort((a, b) => b.likes - a.likes || a.id - b.id)
                .slice(0, 3);

            renderList(mostLikedList, mostLiked, "No liked comments yet.");
        });
    }

    function initializeWaitingPage() {
        startPolling(async expectedRevision => {
            const proposal = await loadProposal(expectedRevision);

            if (!proposal) return;

            if (proposal.status !== "filtering") {
                redirectTo(destination(proposal.status));
                return;
            }

            renderMetadata(proposal);
        }, FILTERING_INTERVAL);
    }

    setupHeader();

    switch (page) {
        case "support_page_author.html":
            initializeSupportPage();
            break;

        case "change_proposal_page.html":
            initializeChangePage();
            break;

        case "comment_page_author.html":
            initializeCommentsPage();
            break;

        case "waiting_for_approval_page.html":
            initializeWaitingPage();
            break;
    }
})();