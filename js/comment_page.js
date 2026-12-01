(() => {
    const parameters = new URLSearchParams(
        window.location.search
    );

    const proposalId = Number(parameters.get("id"));

    if (
        !Number.isSafeInteger(proposalId) ||
        proposalId <= 0
    ) {
        window.location.replace("/home_page.html");
        return;
    }

    const endpoint = `/api/comments/${proposalId}`;

    const title = document.querySelector(".theme-title");

    const authorName = document.querySelector(
        ".author-info span:last-child"
    );

    const topicName = document.querySelector(".topic-name");

    const messagesList = document.getElementById(
        "debateMessagesList"
    );

    const messageInput = document.querySelector(
        ".message-input"
    );

    const toggleButtons = document.querySelectorAll(
        ".toggle-btn"
    );

    const originalSendButton = document.querySelector(
        ".send-btn"
    );

    const sendButton = originalSendButton.cloneNode(true);

    sendButton.removeAttribute("onclick");
    originalSendButton.replaceWith(sendButton);

    if (typeof window.initInteractions === "function") {
        document.removeEventListener(
            "DOMContentLoaded",
            window.initInteractions
        );
    }

    let currentData = null;
    let busy = false;
    let previousSignature = "";
    let loading = false;
    let revision = 0;
    let redirecting = false;
    let serverTime = 0;
    let synchronizedAt = 0;
    let nextPollAt = 0;
    let checkedDeadline = null;

    const OPEN_INTERVAL = 5000;
    const CLOSED_INTERVAL = 30000;

    function getCurrentTime() {
        return serverTime + Math.floor(
            (performance.now() - synchronizedAt) / 1000
        );
    }

    function scheduleNextPoll() {
        const interval = currentData && !interactionsOpen()
            ? CLOSED_INTERVAL
            : OPEN_INTERVAL;

        nextPollAt = performance.now() + interval;
    }

    function redirectTo(url) {
        if (redirecting) return;

        redirecting = true;
        updateControls();
        window.location.replace(url);
    }

    function beginAction() {
        busy = true;
        revision++;
        updateControls();
    }

    function endAction() {
        busy = false;
        updateControls();
        scheduleNextPoll();
    }

    sendButton.disabled = true;
    messageInput.maxLength = 2000;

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

    function ensureStudent() {
        if (!currentData) {
            return false;
        }

        if (!currentData.viewer) {
            redirectTo("/login.html");
            return false;
        }

        if (currentData.viewer.role !== "student") {
            alert("Only students can participate.");
            return false;
        }

        return true;
    }

    function interactionsOpen() {
        return Boolean(
            currentData &&
            currentData.proposal.status === "support" &&
            !redirecting
        );
    }

    function updateControls() {
        const open = interactionsOpen();

        sendButton.disabled = !open || busy;
        messageInput.disabled = !open || busy;

        toggleButtons.forEach(button => {
            button.disabled = !open || busy;
        });

        if (currentData) {
            messageInput.placeholder = open
                ? "Type your message here..."
                : "Comments are closed for this proposal.";
        }

        messagesList.querySelectorAll(".heart").forEach(heart => {
            heart.setAttribute("aria-disabled", String(!open || busy));
            heart.tabIndex = open && !busy ? 0 : -1;
        });
    }

    function createCommentCard(comment) {
        const article = document.createElement("article");
        article.className = "message-card";
        article.dataset.commentId = comment.id;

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

        heart.src = comment.liked
            ? "/heart_red.svg"
            : "/heart_black.svg";

        heart.alt = comment.liked
            ? "Remove like"
            : "Like";

        heart.dataset.liked = String(
            Boolean(comment.liked)
        );

        heart.setAttribute("role", "button");

        heart.setAttribute(
            "aria-pressed",
            String(Boolean(comment.liked))
        );

        heart.setAttribute(
            "aria-disabled",
            String(!interactionsOpen())
        );

        heart.tabIndex = interactionsOpen() ? 0 : -1;

        heart.addEventListener("click", () => {
            toggleLike(comment);
        });

        heart.addEventListener("keydown", event => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                toggleLike(comment);
            }
        });

        likes.append(count, heart);
        header.append(userInfo, likes);

        const body = document.createElement("div");
        body.className = "message-body";
        body.textContent = comment.content;

        article.append(header, body);

        return article;
    }

    function renderComments(scrollToBottom = false) {
        const scrollPosition = messagesList.scrollTop;

        messagesList.replaceChildren();

        currentData.comments.forEach(comment => {
            messagesList.appendChild(
                createCommentCard(comment)
            );
        });

        if (!currentData.comments.length) {
            const empty = document.createElement("p");
            empty.textContent = "No comments yet.";
            messagesList.appendChild(empty);
        }

        messagesList.scrollTop = scrollToBottom
            ? messagesList.scrollHeight
            : scrollPosition;
    }

    async function loadComments(
        scrollToBottom = false,
        expectedRevision = revision
    ) {
        const data = await request(endpoint);

        if (expectedRevision !== revision || redirecting) return;

        const firstLoad = currentData === null;

        currentData = data;
        serverTime = Number.isFinite(data.now)
            ? data.now
            : Math.floor(Date.now() / 1000);
        synchronizedAt = performance.now();

        if (data.proposal.support_deadline !== checkedDeadline) {
            checkedDeadline = null;
        }

        scheduleNextPoll();

        title.textContent = data.proposal.title;
        authorName.textContent = data.proposal.author;
        topicName.textContent = data.proposal.topic;

        const signature = JSON.stringify([
            data.proposal,
            data.viewer,
            data.comments
        ]);

        if (
            signature !== previousSignature ||
            scrollToBottom
        ) {
            previousSignature = signature;

            renderComments(
                scrollToBottom || firstLoad
            );
        }

        updateControls();
    }

    async function refreshComments() {
        if (busy || loading || document.hidden || redirecting) return;

        loading = true;
        const expectedRevision = revision;

        try {
            await loadComments(false, expectedRevision);

        } catch (error) {
            if (expectedRevision !== revision || redirecting) return;

            if (error.status === 404) {
                alert(error.message);
                redirectTo("/home_page.html");
            } else if (error.status === 401) {
                redirectTo("/login.html");
            } else {
                console.error(error);

                if (!currentData) {
                    title.textContent = "Unable to load proposal";
                }
            }
        } finally {
            loading = false;

            if (expectedRevision === revision && !redirecting) {
                scheduleNextPoll();
            }
        }
    }

    function tick() {
        if (busy || loading || document.hidden || redirecting) return;

        const deadline = currentData?.proposal.support_deadline;

        if (
            interactionsOpen() &&
            Number.isFinite(deadline) &&
            getCurrentTime() >= deadline &&
            checkedDeadline !== deadline
        ) {
            checkedDeadline = deadline;
            refreshComments();
            return;
        }

        if (performance.now() >= nextPollAt) {
            refreshComments();
        }
    }

    async function refreshAfterAction(scrollToBottom = false) {
        try {
            await loadComments(scrollToBottom);
        } catch (error) {
            if (error.status === 401) {
                redirectTo("/login.html");
            } else if (error.status === 404) {
                redirectTo("/home_page.html");
            } else {
                console.error(error);
            }
        }
    }

    async function handleActionError(error) {
        if (error.status === 401) {
            redirectTo("/login.html");
        } else {
            alert(error.message);

            if (error.status === 404) {
                redirectTo("/home_page.html");
            } else {
                await refreshAfterAction();
            }
        }
    }

    async function sendComment() {
        if (
            busy ||
            !interactionsOpen() ||
            !ensureStudent()
        ) {
            return;
        }

        const content = messageInput.value.trim();

        if (!content) return;

        if (content.length > 2000) {
            alert("Comments cannot exceed 2000 characters.");
            return;
        }

        const anonymous = toggleButtons[0]
            .classList.contains("active");

        beginAction();

        try {
            await request(endpoint, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    content,
                    anonymous
                })
            });

            messageInput.value = "";

            await refreshAfterAction(true);

        } catch (error) {
            await handleActionError(error);
        } finally {
            endAction();
        }
    }

    async function toggleLike(comment) {
        if (
            busy ||
            !interactionsOpen() ||
            !ensureStudent()
        ) {
            return;
        }

        const latestComment = currentData.comments.find(
            item => item.id === comment.id
        );

        if (!latestComment) return;

        beginAction();

        try {
            await request(
                `${endpoint}/${comment.id}/like`,
                {
                    method: "PUT",
                    headers: {
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        liked: !Boolean(latestComment.liked)
                    })
                }
            );

            await refreshAfterAction();

        } catch (error) {
            await handleActionError(error);
        } finally {
            endAction();
        }
    }

    sendButton.addEventListener("click", sendComment);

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
        window.location.href = "/home_page.html";
    });

    accountButton.addEventListener("click", async () => {
        if (!currentData || busy || redirecting) return;

        if (!currentData.viewer) {
            redirectTo("/login.html");
            return;
        }

        const logout = confirm(
            `Signed in as ${currentData.viewer.name}.\n\nDo you want to log out?`
        );

        if (!logout) return;

        beginAction();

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
            alert(error.message);
        } finally {
            endAction();
        }
    });

    updateControls();
    refreshComments();

    setInterval(tick, 1000);

    document.addEventListener("visibilitychange", () => {
        if (!document.hidden) {
            refreshComments();
        }
    });

    window.addEventListener("pageshow", event => {
        if (event.persisted) refreshComments();
    });
})();