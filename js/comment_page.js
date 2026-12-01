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

    sendButton.disabled = true;
    messageInput.maxLength = 2000;

    async function request(url, options = {}) {
        const response = await fetch(url, {
            credentials: "same-origin",
            cache: "no-store",
            ...options
        });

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
            window.location.href = "/login.html";
            return false;
        }

        if (currentData.viewer.role !== "student") {
            alert("Only students can participate.");
            return false;
        }

        return true;
    }

    function interactionsOpen() {
        return currentData &&
            currentData.proposal.status === "support";
    }

    function updateControls() {
        const open = interactionsOpen();

        sendButton.disabled = !open || busy;
        messageInput.disabled = !open || busy;

        toggleButtons.forEach(button => {
            button.disabled = !open || busy;
        });

        messageInput.placeholder = open
            ? "Type your message here..."
            : "Comments are closed for this proposal.";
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
            ? "heart_red.svg"
            : "heart_black.svg";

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

    async function loadComments(scrollToBottom = false) {
        const data = await request(endpoint);

        const firstLoad = currentData === null;

        currentData = data;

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
        if (busy) return;

        busy = true;

        try {
            await loadComments();
        } catch (error) {
            if (error.status === 404) {
                alert(error.message);
                window.location.replace("/home_page.html");
            } else {
                console.error(error);

                if (!currentData) {
                    title.textContent = "Unable to load proposal";
                }
            }
        } finally {
            busy = false;
            updateControls();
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

        busy = true;
        updateControls();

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

            await loadComments(true);

        } catch (error) {
            if (error.status === 401) {
                window.location.href = "/login.html";
            } else {
                alert(error.message);
            }
        } finally {
            busy = false;
            updateControls();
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

        busy = true;

        try {
            await request(
                `${endpoint}/${comment.id}/like`,
                {
                    method: "PUT",
                    headers: {
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        liked: !Boolean(comment.liked)
                    })
                }
            );

            await loadComments();

        } catch (error) {
            if (error.status === 401) {
                window.location.href = "/login.html";
            } else {
                alert(error.message);
            }
        } finally {
            busy = false;
            updateControls();
        }
    }

    sendButton.addEventListener("click", sendComment);

    const logoButton = document.querySelector(
        '.header-btn[aria-label="Logo"]'
    );

    const accountButton = document.querySelector(
        '.header-btn[aria-label="Account"]'
    );

    logoButton.addEventListener("click", () => {
        window.location.href = "/home_page.html";
    });

    accountButton.addEventListener("click", async () => {
        if (!currentData || busy) return;

        if (!currentData.viewer) {
            window.location.href = "/login.html";
            return;
        }

        const logout = confirm(
            `Signed in as ${currentData.viewer.name}.\n\nDo you want to log out?`
        );

        if (!logout) return;

        busy = true;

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
            busy = false;
            updateControls();
        }
    });

    refreshComments();

    setInterval(refreshComments, 5000);

    document.addEventListener("visibilitychange", () => {
        if (!document.hidden) {
            refreshComments();
        }
    });
})();