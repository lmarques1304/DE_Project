(() => {
    const emailInput = document.getElementById("email");
    const passwordInput = document.getElementById("password");

    const loginButton = document.getElementById("btn-login");
    const createButton = document.getElementById("btn-create");

    if (typeof redirectToHome === "function") {
        loginButton.removeEventListener("click", redirectToHome);
        createButton.removeEventListener("click", redirectToHome);
    }

    let loading = false;

    function setLoading(value) {
        loading = value;
        loginButton.disabled = value;
        createButton.disabled = value;
        emailInput.disabled = value;
        passwordInput.disabled = value;
    }

    function getCredentials() {
        const email = emailInput.value.trim();
        const password = passwordInput.value;

        if (!emailInput.reportValidity()) {
            return null;
        }

        if (!passwordInput.reportValidity()) {
            return null;
        }

        return { email, password };
    }

    async function request(endpoint, body) {
        const response = await fetch(`/api/auth/${endpoint}`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            credentials: "same-origin",
            body: JSON.stringify(body)
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(
                data.error || "Something went wrong."
            );
        }

        return data;
    }

    function redirectUser(user) {
        if (user.role === "admin") {
            window.location.replace(
                "/admin_aac/proposals_list_page.html"
            );
        } else {
            window.location.replace("/home_page.html");
        }
    }

    async function login() {
        if (loading) return;

        const credentials = getCredentials();

        if (!credentials) return;

        setLoading(true);

        try {
            const data = await request("login", credentials);

            redirectUser(data.user);

        } catch (error) {
            alert(error.message);
            passwordInput.value = "";
        } finally {
            setLoading(false);
        }
    }

    async function register() {
        if (loading) return;

        const credentials = getCredentials();

        if (!credentials) return;

        if (credentials.password.length < 8) {
            alert(
                "Password must contain at least 8 characters."
            );
            return;
        }

        setLoading(true);

        try {
            const name = "Student " +
                crypto.randomUUID().slice(0, 8).toUpperCase();

            const data = await request("register", {
                name,
                ...credentials
            });

            alert(data.message);
            passwordInput.value = "";

        } catch (error) {
            alert(error.message);
        } finally {
            setLoading(false);
        }
    }

    async function checkSession() {
        setLoading(true);

        try {
            const response = await fetch("/api/auth/me", {
                credentials: "same-origin",
                cache: "no-store"
            });

            if (!response.ok) {
                throw new Error("Unable to check session.");
            }

            const data = await response.json();

            if (data.user) {
                redirectUser(data.user);
                return;
            }

        } catch (error) {
            console.error(error);
        } finally {
            setLoading(false);
        }
    }

    loginButton.addEventListener("click", event => {
        event.preventDefault();
        login();
    });

    createButton.addEventListener("click", event => {
        event.preventDefault();
        register();
    });

    [emailInput, passwordInput].forEach(input => {
        input.addEventListener("keydown", event => {
            if (event.key === "Enter") {
                event.preventDefault();
                login();
            }
        });
    });

    const parameters = new URLSearchParams(
        window.location.search
    );

    if (parameters.get("verified") === "1") {
        alert(
            "Your email has been verified. You can now sign in."
        );

        window.history.replaceState(
            {},
            "",
            "/login.html"
        );
    }

    checkSession();
})();