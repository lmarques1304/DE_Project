(() => {
    const parameters = new URLSearchParams(
        window.location.search
    );

    const isCreatePage = window.location.pathname
        .endsWith("/create_proposal_page.html");

    let busy = false;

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

    function replaceButton(selector) {
        const original = document.querySelector(selector);

        if (!original) return null;

        const replacement = original.cloneNode(true);

        replacement.removeAttribute("onclick");

        original.replaceWith(replacement);

        return replacement;
    }

    function handleError(error) {
        if (error.status === 401) {
            window.location.href = "/login.html";
        } else {
            alert(error.message);
        }
    }

    function setupHeader() {
        const logoButton = replaceButton(
            '.header-btn[aria-label="Logo"]'
        );

        const accountButton = replaceButton(
            '.header-btn[aria-label="Account"]'
        );

        if (logoButton) {
            logoButton.addEventListener("click", () => {
                window.location.href = "/home_page.html";
            });
        }

        if (accountButton) {
            accountButton.addEventListener("click", async () => {
                if (busy) return;

                busy = true;

                try {
                    const data = await request("/api/auth/me");

                    if (!data.user) {
                        window.location.href = "/login.html";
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

                    window.location.href = "/login.html";

                } catch (error) {
                    handleError(error);
                } finally {
                    busy = false;
                }
            });
        }
    }

    async function initializeCreatePage() {
        const topic = parameters.get("topic");

        if (!topic) {
            window.location.replace("/home_page.html");
            return;
        }

        const titleInput = document.getElementById(
            "proposal-title"
        );

        const descriptionInput = document.getElementById(
            "proposal-desc"
        );

        const toggleButtons = document.querySelectorAll(
            ".toggle-btn"
        );

        const sendButton = replaceButton(".send-btn");

        let ready = false;

        titleInput.maxLength = 120;
        descriptionInput.maxLength = 3000;

        function updateControls() {
            const disabled = busy || !ready;

            sendButton.disabled = disabled;
            titleInput.disabled = disabled;
            descriptionInput.disabled = disabled;

            toggleButtons.forEach(button => {
                button.disabled = disabled;
            });
        }

        updateControls();

        try {
            const data = await request(
                `/api/debates/${encodeURIComponent(topic)}`
            );

            if (!data.viewer) {
                window.location.replace("/login.html");
                return;
            }

            if (data.viewer.role !== "student") {
                alert("Only students can create proposals.");
                window.location.replace("/home_page.html");
                return;
            }

            if (data.phase !== "finished") {
                alert("The debate has not finished yet.");

                window.location.replace(
                    `/debate_page.html?topic=${encodeURIComponent(topic)}`
                );

                return;
            }

            ready = true;
            updateControls();

        } catch (error) {
            handleError(error);
            return;
        }

        sendButton.addEventListener("click", async () => {
            if (busy || !ready) return;

            const title = titleInput.value.trim();
            const description = descriptionInput.value.trim();

            const anonymous = toggleButtons[0]
                .classList.contains("active");

            if (title.length < 5 || title.length > 120) {
                alert(
                    "The title must contain between 5 and 120 characters."
                );
                return;
            }

            if (
                description.length < 20 ||
                description.length > 3000
            ) {
                alert(
                    "The description must contain between 20 and 3000 characters."
                );
                return;
            }

            busy = true;
            updateControls();

            try {
                const data = await request(
                    "/api/proposals",
                    {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json"
                        },
                        body: JSON.stringify({
                            topic,
                            title,
                            description,
                            anonymous
                        })
                    }
                );

                window.location.replace(
                    `/author_proposal/support_page_author.html?id=${data.proposal.id}`
                );

            } catch (error) {
                handleError(error);
            } finally {
                busy = false;
                updateControls();
            }
        });
    }

    function initializeSupportPage() {
        const id = Number(parameters.get("id"));

        if (!Number.isSafeInteger(id) || id <= 0) {
            window.location.replace("/home_page.html");
            return;
        }

        const endpoint = `/api/proposals/${id}`;

        const title = document.querySelector(
            ".proposal-title"
        );

        const author = document.querySelector(
            ".author-info span:last-child"
        );

        const topic = document.querySelector(
            ".topic-name"
        );

        const description = document.querySelector(
            ".description-box"
        );

        const supportsNumber = document.getElementById(
            "supportsNumber"
        );

        const supportButton = replaceButton("#supportBtn");
        const commentButton = replaceButton("#commentBtn");

        let currentData = null;
        let fullDescription = "";

        supportButton.disabled = true;
        commentButton.disabled = true;
        supportsNumber.textContent = "0";

        const statusLabels = {
            filtering: "FILTERING",
            voting: "VOTING",
            confirmed: "CONFIRMED",
            cancelled: "CANCELLED",
            rejected: "REJECTED",
            expired: "EXPIRED"
        };

        function renderDescription() {
            description.textContent = fullDescription;

            description.removeAttribute("title");
            description.removeAttribute("role");
            description.removeAttribute("tabindex");

            function overflows() {
                return (
                    description.scrollHeight >
                        description.clientHeight ||
                    description.scrollWidth >
                        description.clientWidth
                );
            }

            if (!overflows()) return;

            let low = 0;
            let high = fullDescription.length;

            while (low < high) {
                const middle = Math.ceil(
                    (low + high) / 2
                );

                description.textContent =
                    fullDescription.slice(0, middle) + "...";

                if (overflows()) {
                    high = middle - 1;
                } else {
                    low = middle;
                }
            }

            description.textContent =
                fullDescription.slice(0, low) + "...";

            description.title =
                "Click to read the full description";

            description.tabIndex = 0;
            description.setAttribute("role", "button");
        }

        description.addEventListener("click", () => {
            if (description.hasAttribute("role")) {
                alert(fullDescription);
            }
        });

        description.addEventListener("keydown", event => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                description.click();
            }
        });

        window.addEventListener(
            "resize",
            renderDescription
        );

        async function showVersionHistory() {
            try {
                const data = await request(
                    `/api/author/${id}/versions`
                );

                const history = data.versions.map(version => {
                    return [
                        `VERSION ${version.version}`,
                        new Date(
                            version.created_at * 1000
                        ).toLocaleString("en-GB"),
                        version.title,
                        version.description
                    ].join("\n");
                }).join("\n\n--------------------\n\n");

                alert(
                    history || "No version history available."
                );

            } catch (error) {
                handleError(error);
            }
        }

        function renderProposal() {
            if (!currentData) return;

            const proposal = currentData.proposal;
            const viewer = currentData.viewer;

            title.textContent = proposal.title;

            if (proposal.current_version > 1) {
                title.textContent += " (Edited)";
                title.title = "Click to view version history";
                title.tabIndex = 0;
                title.setAttribute("role", "button");

                title.onclick = showVersionHistory;

                title.onkeydown = event => {
                    if (
                        event.key === "Enter" ||
                        event.key === " "
                    ) {
                        event.preventDefault();
                        showVersionHistory();
                    }
                };
            } else {
                title.removeAttribute("title");
                title.removeAttribute("tabindex");
                title.removeAttribute("role");

                title.onclick = null;
                title.onkeydown = null;
            }

            author.textContent = proposal.author;
            topic.textContent = proposal.topic;

            if (fullDescription !== proposal.description) {
                fullDescription = proposal.description;
                renderDescription();
            }

            supportsNumber.textContent =
                `${proposal.supports} / ${proposal.support_threshold}`;

            supportButton.classList.toggle(
                "supported",
                Boolean(proposal.supported)
            );

            supportButton.setAttribute(
                "aria-pressed",
                String(Boolean(proposal.supported))
            );

            commentButton.disabled = busy;

            if (proposal.status !== "support") {
                supportButton.textContent =
                    statusLabels[proposal.status] || "CLOSED";

                supportButton.disabled = true;
                return;
            }

            if (proposal.is_author) {
                supportButton.textContent = "YOUR PROPOSAL";
                supportButton.disabled = true;
                return;
            }

            const needsReview =
                proposal.supported &&
                proposal.supported_version <
                    proposal.current_version;

            supportButton.textContent = needsReview
                ? "REVIEW SUPPORT"
                : proposal.supported
                    ? "SUPPORTED"
                    : "SUPPORT";

            supportButton.disabled =
                busy ||
                Boolean(viewer && viewer.role !== "student");
        }

        async function loadProposal() {
            currentData = await request(endpoint);

            const proposal = currentData.proposal;

            if (proposal.is_author) {
                if (proposal.status === "support") {
                    window.location.replace(
                        `/author_proposal/support_page_author.html?id=${id}`
                    );

                    return;
                }

                if (
                    proposal.status === "filtering" ||
                    proposal.status === "expired"
                ) {
                    window.location.replace(
                        `/author_proposal/waiting_for_approval_page.html?id=${id}`
                    );

                    return;
                }
            }

            renderProposal();
        }

        async function refreshProposal() {
            if (busy || document.hidden) return;

            busy = true;

            try {
                await loadProposal();

            } catch (error) {
                if (
                    error.status === 404 ||
                    error.status === 400
                ) {
                    alert(error.message);

                    window.location.replace(
                        "/home_page.html"
                    );

                } else {
                    console.error(error);

                    if (!currentData) {
                        title.textContent =
                            "Unable to load proposal";
                    }
                }

            } finally {
                busy = false;
                renderProposal();
            }
        }

        supportButton.addEventListener("click", async () => {
            if (busy || !currentData) return;

            if (!currentData.viewer) {
                window.location.href = "/login.html";
                return;
            }

            if (
                currentData.viewer.role !== "student" ||
                currentData.proposal.is_author ||
                currentData.proposal.status !== "support"
            ) {
                return;
            }

            const proposal = currentData.proposal;

            let nextSupport = !Boolean(
                proposal.supported
            );

            if (
                proposal.supported &&
                proposal.supported_version <
                    proposal.current_version
            ) {
                const keepSupport = confirm(
                    "This proposal has been updated. Do you want to confirm your support for the new version?"
                );

                if (keepSupport) {
                    nextSupport = true;

                } else {
                    const removeSupport = confirm(
                        "Do you want to remove your support?"
                    );

                    if (!removeSupport) return;

                    nextSupport = false;
                }
            }

            busy = true;
            renderProposal();

            try {
                const data = await request(
                    `${endpoint}/support`,
                    {
                        method: "PUT",
                        headers: {
                            "Content-Type": "application/json"
                        },
                        body: JSON.stringify({
                            supported: nextSupport
                        })
                    }
                );

                currentData.proposal = data.proposal;

                renderProposal();

                if (data.proposal.status === "filtering") {
                    alert(
                        "The proposal has reached the required number of supports and will now be reviewed by AAC."
                    );
                }

            } catch (error) {
                handleError(error);

                if (error.status === 403) {
                    try {
                        await loadProposal();
                    } catch (refreshError) {
                        console.error(refreshError);
                    }
                }

            } finally {
                busy = false;
                renderProposal();
            }
        });

        commentButton.addEventListener("click", () => {
            if (!currentData) return;

            window.location.href =
                `/comment_page.html?id=${id}`;
        });

        refreshProposal();

        setInterval(refreshProposal, 1000);

        document.addEventListener(
            "visibilitychange",
            () => {
                if (!document.hidden) {
                    refreshProposal();
                }
            }
        );
    }

    setupHeader();

    if (isCreatePage) {
        initializeCreatePage();
    } else {
        initializeSupportPage();
    }
})();