(() => {
    const parameters = new URLSearchParams(window.location.search);

    const topicSlug = parameters.get("topic");

    if (!topicSlug) {
        window.location.replace("/home_page.html");
        return;
    }

    const endpoint = `/api/debates/${encodeURIComponent(topicSlug)}`;

    const isFinishedPage = window.location.pathname
        .endsWith("/debate_page2.html");

    const title = document.querySelector(".theme-title");
    const messagesList = document.querySelector(".messages-list");
    const mostLikedList = document.querySelector(".modal-body");
    const modal = document.getElementById("mostLikedModal");
    const messageInput = document.querySelector(".message-input");
    const toggleButtons = document.querySelectorAll(".toggle-btn");

    let currentData = null;
    let replyTo = null;
    let busy = false;
    let previousSignature = "";
    let loading = false;
    let revision = 0;
    let serverTime = 0;
    let synchronizedAt = 0;
    let nextPollAt = 0;
    let deadlineRequested = false;
    let timer = null;
    let redirecting = false;

    const ACTIVE_INTERVAL = 3000;
    const FINISHED_INTERVAL = 10000;

    function getPollInterval() {
        return currentData?.phase === "finished"
            ? FINISHED_INTERVAL
            : ACTIVE_INTERVAL;
    }

    function getCurrentTime() {
        return serverTime + Math.floor(
            (performance.now() - synchronizedAt) / 1000
        );
    }

    function scheduleNextPoll() {
        nextPollAt = performance.now() + getPollInterval();
    }

    function beginAction() {
        busy = true;
        revision++;
        updateControls();
    }

    function endAction() {
        busy = false;
        updateControls();
    }

    function updateControls() {
        const restricted = Boolean(
            currentData?.viewer &&
            currentData.viewer.role !== "student"
        );

        if (sendButton) {
            sendButton.disabled =
                busy ||
                currentData?.phase !== "active" ||
                restricted;
        }

        if (proposeButton) {
            proposeButton.disabled =
                busy ||
                currentData?.phase !== "finished" ||
                restricted;
        }
    }

    if (typeof window.loadDebateData === "function") {
        document.removeEventListener(
            "DOMContentLoaded",
            window.loadDebateData
        );
    }

    function replaceButton(selector) {
        const original = document.querySelector(selector);

        if (!original) return null;

        const replacement = original.cloneNode(true);

        replacement.removeAttribute("onclick");
        original.replaceWith(replacement);

        return replacement;
    }

    const sendButton = replaceButton(".send-btn");
    const proposeButton = replaceButton(".propose-btn");

    if (sendButton) {
        sendButton.disabled = true;
    }

    if (proposeButton) {
        proposeButton.disabled = true;
    }

    messagesList.replaceChildren();
    mostLikedList.replaceChildren();

    async function request(url, options = {}) {
        const response = await fetch(url, {
            credentials: "same-origin",
            cache: "no-store",
            ...options
        });

        const contentType =
            response.headers.get("content-type") || "";

        if (!contentType.includes("application/json")) {
            throw new Error("Invalid server response.");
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

    function formatRemaining(deadline, now) {
        const remaining = Math.max(0, deadline - now);

        const days = Math.floor(remaining / 86400);
        const hours = Math.floor((remaining % 86400) / 3600);
        const minutes = Math.floor((remaining % 3600) / 60);
        const seconds = remaining % 60;

        if (days > 0) {
            return `${days}d ${hours}h`;
        }

        if (hours > 0) {
            return `${hours}h ${minutes}m`;
        }

        if (minutes > 0) {
            return `${minutes}m ${seconds}s`;
        }

        return `${seconds}s`;
    }

    function renderTitle(data) {
        title.textContent = data.topic.name.toUpperCase();
        timer = null;

        if (data.phase === "active") {
            timer = document.createElement("small");

            title.append(
                document.createElement("br"),
                timer
            );

            updateTimer();
        }
    }

    function updateTimer() {
        if (!timer || !currentData) return;

        const text = `Ends in ${formatRemaining(
            currentData.topic.debate_ends_at,
            getCurrentTime()
        )}`;

        if (timer.textContent !== text) {
            timer.textContent = text;
        }
    }

    function tick() {
        if (document.hidden || redirecting) return;

        updateTimer();

        if (busy || loading) return;

        const deadlineReached =
            currentData?.phase === "active" &&
            getCurrentTime() >= currentData.topic.debate_ends_at;

        if (deadlineReached && !deadlineRequested) {
            deadlineRequested = true;
            refreshDebate();
        } else if (performance.now() >= nextPollAt) {
            refreshDebate();
        }
    }

    function ensureStudent() {
        if (!currentData) return false;

        if (!currentData.viewer) {
            window.location.href = "/login.html";
            return false;
        }

        if (currentData.viewer.role !== "student") {
            alert("Only students can participate in debates.");
            return false;
        }

        return true;
    }

    function clearReply() {
        replyTo = null;

        if (messageInput) {
            messageInput.placeholder = "Type your message here...";
        }
    }

    function selectReply(message) {
        if (
            busy ||
            !messageInput ||
            !currentData ||
            currentData.phase !== "active" ||
            !ensureStudent()
        ) {
            return;
        }

        replyTo = message.id;

        messageInput.placeholder =
            `Reply to ${message.author}... (Esc to cancel)`;

        if (modal) {
            modal.classList.remove("open");
        }

        messageInput.focus();
    }

    function createMessageCard(message, inModal = false) {
        const article = document.createElement("article");
        article.className = "message-card";
        article.dataset.messageId = message.id;

        const header = document.createElement("div");
        header.className = "message-header";

        const userInfo = document.createElement("div");
        userInfo.className = "user-info";

        const avatar = document.createElement("div");
        avatar.className = "avatar";

        const username = document.createElement("span");
        username.className = "username";
        username.textContent = message.author;

        userInfo.append(avatar, username);

        const likes = document.createElement("div");
        likes.className = "likes";

        const count = document.createElement("span");
        count.className = "like-count";
        count.textContent = message.likes;

        const heart = document.createElement("img");
        heart.className = "heart";

        heart.src = message.liked
            ? "/heart_red.svg"
            : "/heart_black.svg";

        heart.alt = message.liked ? "Remove like" : "Like";

        heart.dataset.liked = String(Boolean(message.liked));

        heart.tabIndex = 0;
        heart.setAttribute("role", "button");

        heart.setAttribute(
            "aria-pressed",
            String(Boolean(message.liked))
        );

        heart.addEventListener("click", () => {
            toggleLike(message);
        });

        heart.addEventListener("keydown", event => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                toggleLike(message);
            }
        });

        likes.append(count, heart);
        header.append(userInfo, likes);

        const body = document.createElement("div");
        body.className = "message-body";

        let content = message.content;

        if (message.parent_id !== null) {
            const parent = currentData.messages.find(
                item => item.id === message.parent_id
            );

            if (parent) {
                content = `Reply to ${parent.author}:\n${content}`;
            }
        }

        if (isFinishedPage) {
            const limit = inModal ? 75 : 120;

            if (!inModal && content.length > 60) {
                body.classList.add("large");
            }

            body.textContent = content.length > limit
                ? content.slice(0, limit) + "..."
                : content;

            body.title = "Click to read the full message";

            body.addEventListener("click", () => {
                alert(content);
            });

        } else {
            body.textContent = content;
            body.title = "Click to reply";

            body.addEventListener("click", () => {
                selectReply(message);
            });
        }

        body.tabIndex = 0;
        body.setAttribute("role", "button");

        body.addEventListener("keydown", event => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                body.click();
            }
        });

        article.append(header, body);

        return article;
    }

    function renderMessages(scrollToBottom = false) {
        const scrollPosition = messagesList.scrollTop;
        const modalScrollPosition = mostLikedList.scrollTop;

        messagesList.replaceChildren();
        mostLikedList.replaceChildren();

        currentData.messages.forEach(message => {
            messagesList.appendChild(
                createMessageCard(message)
            );
        });

        const mostLiked = [...currentData.messages]
            .filter(message => message.likes > 0)
            .sort((a, b) => {
                return b.likes - a.likes || a.id - b.id;
            })
            .slice(0, 3);

        mostLiked.forEach(message => {
            mostLikedList.appendChild(
                createMessageCard(message, true)
            );
        });

        if (!currentData.messages.length) {
            const empty = document.createElement("p");

            empty.textContent = "No messages yet.";

            messagesList.appendChild(empty);
        }

        if (!mostLiked.length) {
            const empty = document.createElement("p");

            empty.textContent = "No liked messages yet.";

            mostLikedList.appendChild(empty);
        }

        messagesList.scrollTop = scrollToBottom
            ? messagesList.scrollHeight
            : scrollPosition;

        mostLikedList.scrollTop = modalScrollPosition;
    }

    async function loadDebate(
        scrollToBottom = false,
        expectedRevision = revision
    ) {
        const data = await request(endpoint);

        if (expectedRevision !== revision || redirecting) {
            return;
        }

        if (data.phase === "finished" && !isFinishedPage) {
            redirecting = true;

            window.location.replace(
                `/debate_page2.html?topic=${encodeURIComponent(topicSlug)}`
            );

            return;
        }

        if (data.phase === "active" && isFinishedPage) {
            redirecting = true;

            window.location.replace(
                `/debate_page.html?topic=${encodeURIComponent(topicSlug)}`
            );

            return;
        }

        const firstLoad = currentData === null;

        currentData = data;
        serverTime = data.now;
        synchronizedAt = performance.now();
        deadlineRequested = false;

        scheduleNextPoll();
        renderTitle(data);
        updateControls();

        const signature = JSON.stringify([
            data.topic,
            data.phase,
            data.viewer,
            data.messages
        ]);

        if (
            signature !== previousSignature ||
            scrollToBottom
        ) {
            previousSignature = signature;

            renderMessages(
                scrollToBottom ||
                (firstLoad && !isFinishedPage)
            );
        }
    }

    async function refreshDebate() {
        if (
            busy ||
            loading ||
            document.hidden ||
            redirecting
        ) {
            return;
        }

        loading = true;
        const expectedRevision = revision;

        try {
            await loadDebate(false, expectedRevision);

        } catch (error) {
            if (expectedRevision !== revision) return;

            if (
                error.status === 403 ||
                error.status === 404
            ) {
                redirecting = true;
                alert(error.message);
                window.location.replace("/home_page.html");

            } else if (!currentData) {
                title.textContent = "Unable to load debate";
                console.error(error);

            } else {
                console.error(error);
            }

        } finally {
            loading = false;

            if (expectedRevision === revision) {
                scheduleNextPoll();
            }
        }
    }

    async function toggleLike(message) {
        if (busy || redirecting || !ensureStudent()) return;

        const latestMessage = currentData.messages.find(
            item => item.id === message.id
        );

        if (!latestMessage) return;

        beginAction();

        try {
            await request(
                `${endpoint}/messages/${message.id}/like`,
                {
                    method: "PUT",
                    headers: {
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        liked: !Boolean(latestMessage.liked)
                    })
                }
            );

            await loadDebate();

        } catch (error) {
            if (error.status === 401) {
                window.location.href = "/login.html";
            } else {
                alert(error.message);
            }

        } finally {
            endAction();
        }
    }

    async function sendMessage() {
        if (busy || redirecting || !ensureStudent()) return;

        if (currentData.phase !== "active") {
            alert("The debate has finished.");
            return;
        }

        const content = messageInput.value.trim();

        if (!content) return;

        if (content.length > 2000) {
            alert("Messages cannot exceed 2000 characters.");
            return;
        }

        const anonymous = toggleButtons[0]
            .classList.contains("active");

        beginAction();
        messageInput.disabled = true;

        try {
            await request(`${endpoint}/messages`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    content,
                    anonymous,
                    parent_id: replyTo
                })
            });

            messageInput.value = "";
            clearReply();

            await loadDebate(true);

        } catch (error) {
            if (error.status === 401) {
                window.location.href = "/login.html";

            } else {
                alert(error.message);

                if (error.status === 403) {
                    try {
                        await loadDebate();
                    } catch (refreshError) {
                        console.error(refreshError);
                    }
                }
            }

        } finally {
            messageInput.disabled = false;
            endAction();
        }
    }

    if (sendButton) {
        sendButton.addEventListener("click", sendMessage);

        messageInput.maxLength = 2000;

        messageInput.addEventListener("keydown", event => {
            if (event.key === "Escape") {
                clearReply();
            }
        });
    }

    if (proposeButton) {
        proposeButton.addEventListener("click", () => {
            if (!ensureStudent()) return;

            if (currentData.phase !== "finished") return;

            window.location.href =
                `/create_proposal_page.html?topic=${encodeURIComponent(topicSlug)}`;
        });
    }

    const logoButton = replaceButton(
        '.header-btn[aria-label="Logo"]'
    );

    const accountButton = replaceButton(
        '.header-btn[aria-label="Account"]'
    );

    const backButton = document.querySelector(
        '.header-btn[aria-label="Back"]'
    );

    if (backButton && !backButton.querySelector("img")) {
        const image = document.createElement("img");

        image.src = "/back.svg";
        image.alt = "Back";

        backButton.appendChild(image);
    }

    if (logoButton) {
        logoButton.addEventListener("click", () => {
            window.location.href = "/home_page.html";
        });
    }

    if (accountButton) {
        accountButton.addEventListener("click", async () => {
            if (!currentData || busy || redirecting) return;

            if (!currentData.viewer) {
                window.location.href = "/login.html";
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

                window.location.href = "/login.html";

            } catch (error) {
                alert(error.message);

            } finally {
                endAction();
            }
        });
    }

    refreshDebate();

    setInterval(tick, 1000);

    document.addEventListener("visibilitychange", () => {
        if (!document.hidden) {
            refreshDebate();
        }
    });

    window.addEventListener("pageshow", refreshDebate);
})();