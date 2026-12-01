(() => {
    const listUrl = "/admin_aac/proposals_list_page.html";

    const isListPage = window.location.pathname
        .endsWith("/proposals_list_page.html");

    const parameters = new URLSearchParams(
        window.location.search
    );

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
            window.location.replace("/login.html");
            return;
        }

        alert(error.message);

        if (error.status === 403) {
            window.location.replace("/home_page.html");
        }

        if (
            error.status === 404 ||
            error.status === 409
        ) {
            window.location.replace(listUrl);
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
                if (busy) return;

                window.location.href = listUrl;
            });
        }

        if (accountButton) {
            accountButton.addEventListener("click", async () => {
                if (busy) return;

                busy = true;

                try {
                    const data = await request("/api/auth/me");

                    if (!data.user) {
                        window.location.replace("/login.html");
                        return;
                    }

                    const logout = confirm(
                        `Signed in as ${data.user.name} (AAC Administrator).\n\nDo you want to log out?`
                    );

                    if (!logout) return;

                    await request("/api/auth/logout", {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json"
                        },
                        body: JSON.stringify({})
                    });

                    window.location.replace("/login.html");

                } catch (error) {
                    handleError(error);
                } finally {
                    busy = false;
                }
            });
        }
    }

    function initializeListPage() {
        const grid = document.querySelector(
            ".proposals-grid"
        );

        const backButton = replaceButton(
            '.header-btn[aria-label="Back"]'
        );

        let loading = false;
        let previousSignature = null;

        grid.replaceChildren();

        const loadingMessage = document.createElement("p");
        loadingMessage.textContent = "Loading proposals...";
        grid.appendChild(loadingMessage);

        backButton.addEventListener("click", () => {
            if (busy) return;

            window.location.href = "/home_page.html";
        });

        function createCard(proposal) {
            const card = document.createElement("div");

            card.className = "proposal-card";
            card.tabIndex = 0;
            card.setAttribute("role", "button");

            const title = document.createElement("div");
            title.className = "card-title";

            title.textContent =
                proposal.title.length > 65
                    ? proposal.title.slice(0, 65) + "..."
                    : proposal.title;

            card.title = proposal.title;

            const topic = document.createElement("div");
            topic.className = "card-desc";
            topic.textContent = proposal.topic;

            const supports = document.createElement("div");
            supports.className = "card-desc";

            supports.textContent =
                `${proposal.supports} / ${proposal.support_threshold} supports`;

            card.append(title, topic, supports);

            function openProposal() {
                if (busy) return;

                window.location.href =
                    `/admin_aac/filtering_phase_page.html?id=${proposal.id}`;
            }

            card.addEventListener(
                "click",
                openProposal
            );

            card.addEventListener("keydown", event => {
                if (
                    event.key === "Enter" ||
                    event.key === " "
                ) {
                    event.preventDefault();
                    openProposal();
                }
            });

            return card;
        }

        async function loadProposals() {
            if (loading || busy || document.hidden) return;

            loading = true;

            try {
                const data = await request(
                    "/api/admin/proposals"
                );

                const signature = JSON.stringify(
                    data.proposals
                );

                if (signature === previousSignature) return;

                previousSignature = signature;

                grid.replaceChildren();

                if (!data.proposals.length) {
                    const empty = document.createElement("p");

                    empty.textContent =
                        "No proposals awaiting approval.";

                    grid.appendChild(empty);

                    return;
                }

                data.proposals.forEach(proposal => {
                    grid.appendChild(
                        createCard(proposal)
                    );
                });

            } catch (error) {
                if (
                    error.status === 401 ||
                    error.status === 403
                ) {
                    handleError(error);
                } else {
                    console.error(error);

                    if (previousSignature === null) {
                        loadingMessage.textContent =
                            "Unable to load proposals.";
                    }
                }
            } finally {
                loading = false;
            }
        }

        loadProposals();

        setInterval(loadProposals, 1000);

        document.addEventListener(
            "visibilitychange",
            loadProposals
        );

        window.addEventListener(
            "pageshow",
            loadProposals
        );
    }

    function initializeFilteringPage() {
        const id = Number(parameters.get("id"));

        if (!Number.isSafeInteger(id) || id <= 0) {
            window.location.replace(listUrl);
            return;
        }

        const endpoint = `/api/admin/proposals/${id}`;

        const acceptButton = replaceButton("#acceptBtn");
        const rejectButton = replaceButton("#rejectBtn");
        const backButton = replaceButton("#backBtn");

        const addEntityButton = replaceButton(
            "#addEntityBtn"
        );

        const approveSendButton = replaceButton(
            ".popup-send-btn"
        );

        const rejectSendButton = replaceButton(
            ".send-rejection-btn"
        );

        const mainContent = document.getElementById(
            "mainContent"
        );

        const mainFooter = document.getElementById(
            "mainFooter"
        );

        const rejectionContent = document.getElementById(
            "rejectionContent"
        );

        const rejectionFooter = document.getElementById(
            "rejectionFooter"
        );

        const acceptPopup = document.getElementById(
            "acceptPopup"
        );

        const entitiesContainer = document.getElementById(
            "entitiesContainer"
        );

        const rejectionInput = document.querySelector(
            ".rejection-textarea"
        );

        const popupNote = document.querySelector(
            ".popup-note"
        );

        const originalNote = popupNote.textContent.trim();

        const rowTemplate = entitiesContainer.querySelector(
            ".popup-form-group"
        ).cloneNode(true);

        const descriptionBox = document.querySelector(
            ".description-box"
        );

        let entities = [];
        let ready = false;
        let fullDescription = "";

        rejectionInput.maxLength = 3000;

        const datalist = document.createElement("datalist");
        datalist.id = "availableEntities";

        document.body.appendChild(datalist);

        function getRows() {
            return Array.from(
                entitiesContainer.querySelectorAll(
                    ".popup-form-group"
                )
            );
        }

        function updateControls() {
            const disabled = !ready || busy;

            acceptButton.disabled = disabled;
            rejectButton.disabled = disabled;
            approveSendButton.disabled = disabled;
            rejectSendButton.disabled = disabled;
            rejectionInput.disabled = disabled;

            addEntityButton.disabled =
                disabled ||
                getRows().length >= entities.length;

            getRows().forEach(row => {
                row.querySelector(
                    ".entity input"
                ).disabled = disabled;
            });
        }

        function findEntity(value) {
            const normalized = value.trim().toLowerCase();

            return entities.find(entity => {
                return (
                    entity.abbreviation.toLowerCase() ===
                        normalized ||
                    entity.name.toLowerCase() === normalized
                );
            });
        }

        function getSelectedEntities() {
            const selected = [];
            const ids = new Set();

            let invalid = false;
            let duplicate = false;

            getRows().forEach(row => {
                const entityInput = row.querySelector(
                    ".entity input"
                );

                const numberInput = row.querySelector(
                    ".number input"
                );

                const value = entityInput.value.trim();

                numberInput.value = "";

                if (!value) return;

                const entity = findEntity(value);

                if (!entity) {
                    invalid = true;
                    return;
                }

                numberInput.value = entity.minimum_votes;

                if (ids.has(entity.id)) {
                    duplicate = true;
                    return;
                }

                ids.add(entity.id);
                selected.push(entity);
            });

            return {
                selected,
                invalid,
                duplicate
            };
        }

        function calculateQuorum(selected) {
            if (!selected.length) return 0;

            const total = selected.reduce(
                (sum, entity) => {
                    return sum + entity.minimum_votes;
                },
                0
            );

            return Math.ceil(
                total / selected.length
            );
        }

        function updateQuorum() {
            const result = getSelectedEntities();

            if (result.invalid) {
                popupNote.textContent =
                    "Please select a valid entity from the available options.";
                return;
            }

            if (result.duplicate) {
                popupNote.textContent =
                    "The same entity cannot be selected twice.";
                return;
            }

            if (!result.selected.length) {
                popupNote.textContent = originalNote;
                return;
            }

            const quorum = calculateQuorum(
                result.selected
            );

            popupNote.textContent =
                `${originalNote} Required quorum: ${quorum} votes.`;
        }

        function setupEntityRow(row) {
            const input = row.querySelector(
                ".entity input"
            );

            const numberInput = row.querySelector(
                ".number input"
            );

            input.setAttribute(
                "list",
                "availableEntities"
            );

            input.autocomplete = "off";
            input.placeholder = "Select entity";

            numberInput.readOnly = true;

            input.addEventListener(
                "input",
                updateQuorum
            );

            input.addEventListener(
                "change",
                updateQuorum
            );
        }

        function populateEntities() {
            datalist.replaceChildren();

            entities.forEach(entity => {
                const option = document.createElement(
                    "option"
                );

                option.value = entity.abbreviation;
                option.label = entity.name;

                datalist.appendChild(option);
            });

            getRows().forEach(setupEntityRow);

            updateQuorum();
        }

        function renderDescription() {
            descriptionBox.textContent = fullDescription;

            descriptionBox.removeAttribute("title");
            descriptionBox.removeAttribute("role");
            descriptionBox.removeAttribute("tabindex");

            function overflows() {
                return (
                    descriptionBox.scrollHeight >
                        descriptionBox.clientHeight ||
                    descriptionBox.scrollWidth >
                        descriptionBox.clientWidth
                );
            }

            if (!overflows()) return;

            let low = 0;
            let high = fullDescription.length;

            while (low < high) {
                const middle = Math.ceil(
                    (low + high) / 2
                );

                descriptionBox.textContent =
                    fullDescription.slice(0, middle) + "...";

                if (overflows()) {
                    high = middle - 1;
                } else {
                    low = middle;
                }
            }

            descriptionBox.textContent =
                fullDescription.slice(0, low) + "...";

            descriptionBox.title =
                "Click to read the full description";

            descriptionBox.tabIndex = 0;

            descriptionBox.setAttribute(
                "role",
                "button"
            );
        }

        descriptionBox.addEventListener("click", () => {
            if (descriptionBox.hasAttribute("role")) {
                alert(fullDescription);
            }
        });

        descriptionBox.addEventListener("keydown", event => {
            if (
                event.key === "Enter" ||
                event.key === " "
            ) {
                event.preventDefault();
                descriptionBox.click();
            }
        });

        window.addEventListener("resize", () => {
            if (mainContent.style.display !== "none") {
                renderDescription();
            }
        });

        function renderProposal(proposal) {
            document.querySelector(
                ".proposal-title"
            ).textContent = proposal.title;

            document.querySelector(
                ".author-row-details span:last-child"
            ).textContent = proposal.anonymous
                ? `${proposal.author} (Anonymous publicly)`
                : proposal.author;

            document.querySelector(
                ".topic-name"
            ).textContent = proposal.topic;

            document.querySelector(
                ".supports-count strong"
            ).textContent =
                `${proposal.supports} / ${proposal.support_threshold}`;

            fullDescription = proposal.description;

            renderDescription();
        }

        function showRejection() {
            mainContent.style.display = "none";
            mainFooter.style.display = "none";

            rejectionContent.classList.add("active");
            rejectionFooter.classList.add("active");

            rejectionInput.focus();
        }

        function closeRejection() {
            rejectionContent.classList.remove("active");
            rejectionFooter.classList.remove("active");

            mainContent.style.display = "flex";
            mainFooter.style.display = "flex";

            renderDescription();
        }

        acceptButton.addEventListener("click", () => {
            if (!ready || busy) return;

            acceptPopup.classList.add("active");
        });

        rejectButton.addEventListener("click", () => {
            if (!ready || busy) return;

            showRejection();
        });

        backButton.addEventListener("click", () => {
            if (busy) return;

            if (acceptPopup.classList.contains("active")) {
                acceptPopup.classList.remove("active");
                return;
            }

            if (
                rejectionContent.classList.contains("active")
            ) {
                closeRejection();
                return;
            }

            window.location.replace(listUrl);
        });

        addEntityButton.addEventListener("click", () => {
            if (
                busy ||
                !ready ||
                getRows().length >= entities.length
            ) {
                return;
            }

            const row = rowTemplate.cloneNode(true);

            row.querySelector(
                ".entity input"
            ).value = "";

            row.querySelector(
                ".number input"
            ).value = "";

            entitiesContainer.appendChild(row);

            setupEntityRow(row);

            updateControls();
            updateQuorum();

            entitiesContainer.scrollTop =
                entitiesContainer.scrollHeight;

            row.querySelector(".entity input").focus();
        });

        approveSendButton.addEventListener("click", async () => {
            if (!ready || busy) return;

            const result = getSelectedEntities();

            if (result.invalid) {
                alert("Please select valid entities.");
                return;
            }

            if (result.duplicate) {
                alert("An entity cannot be selected twice.");
                return;
            }

            if (!result.selected.length) {
                alert("Please select at least one entity.");
                return;
            }

            const quorum = calculateQuorum(
                result.selected
            );

            const confirmed = confirm(
                `Approve this proposal?\n\nRequired quorum: ${quorum} votes.\n\nThe official voting phase will start immediately.`
            );

            if (!confirmed) return;

            busy = true;
            updateControls();

            try {
                const data = await request(
                    `${endpoint}/approve`,
                    {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json"
                        },
                        body: JSON.stringify({
                            entityIds: result.selected.map(
                                entity => entity.id
                            )
                        })
                    }
                );

                alert(
                    `${data.message}\n\nRequired quorum: ${data.quorum} votes.`
                );

                window.location.replace(listUrl);

            } catch (error) {
                handleError(error);
            } finally {
                busy = false;
                updateControls();
            }
        });

        rejectSendButton.addEventListener("click", async () => {
            if (!ready || busy) return;

            const reason = rejectionInput.value.trim();

            if (!reason || reason.length > 3000) {
                alert(
                    "Please provide a valid rejection justification."
                );

                rejectionInput.focus();
                return;
            }

            const confirmed = confirm(
                "Are you sure you want to reject this proposal? The justification will be publicly available."
            );

            if (!confirmed) return;

            busy = true;
            updateControls();

            try {
                const data = await request(
                    `${endpoint}/reject`,
                    {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json"
                        },
                        body: JSON.stringify({
                            reason
                        })
                    }
                );

                alert(data.message);

                window.location.replace(listUrl);

            } catch (error) {
                handleError(error);
            } finally {
                busy = false;
                updateControls();
            }
        });

        async function loadProposal() {
            updateControls();

            try {
                const data = await request(endpoint);

                entities = data.entities;

                renderProposal(data.proposal);
                populateEntities();

                ready = true;

                updateControls();

            } catch (error) {
                handleError(error);
            }
        }

        loadProposal();
    }

    setupHeader();

    if (isListPage) {
        initializeListPage();
    } else {
        initializeFilteringPage();
    }
})();