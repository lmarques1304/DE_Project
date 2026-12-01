// account-popup.js

document.addEventListener("DOMContentLoaded", function() {
    // 1. Injetar o CSS do Pop-up na página
    const style = document.createElement('style');
    style.innerHTML = `
        .account-popup-overlay {
            position: fixed;
            top: 0;
            left: 0;
            width: 100vw;
            height: 100vh;
            background: rgba(0, 0, 0, 0.3);
            display: none;
            justify-content: flex-end;
            align-items: flex-start;
            z-index: 9999;
        }

        .account-popup-overlay.active {
            display: flex;
        }

        .account-popup-card {
            width: 100%;
            max-width: 380px;
            background: #ffffff;
            border-radius: 0.8rem;
            box-shadow: 0 0.5rem 1.5rem rgba(0, 0, 0, 0.15);
            padding: 1.5rem;
            display: flex;
            flex-direction: column;
            margin-top: 4.8rem; /* Logo abaixo do header */
            margin-right: 1rem; /* Alinhado à margem direita */
            max-height: 85vh;
            position: relative;
        }

        .popup-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            margin-bottom: 1rem;
            flex-shrink: 0;
        }

        .popup-title {
            font-size: 1.4rem;
            font-weight: 700;
            color: black;
            text-transform: uppercase;
        }

        .popup-close-btn {
            background: none;
            border: none;
            font-size: 1.4rem;
            font-weight: 700;
            cursor: pointer;
            color: black;
        }

        /* Área de conteúdo scrollável */
        .popup-scroll-content {
            flex: 1;
            overflow-y: auto;
            display: flex;
            flex-direction: column;
            gap: 1.2rem;
            padding-right: 0.2rem;
            scrollbar-width: none;
            margin-bottom: 0.5rem;
        }

        .popup-scroll-content::-webkit-scrollbar {
            display: none;
        }

        .popup-section-title {
            font-size: 0.85rem;
            font-weight: 700;
            color: black;
            margin-bottom: 0.4rem;
            text-transform: uppercase;
        }

        .popup-proposal-card {
            background: #F4F4F4;
            border-radius: 0.5rem;
            padding: 0.75rem;
            display: flex;
            flex-direction: column;
            gap: 0.2rem;
            font-size: 0.8rem;
        }

        .popup-proposal-card.success {
            background: #C2E1B1;
        }

        .popup-proposal-card.danger {
            background: #FDA8A6;
        }

        .popup-proposal-title {
            font-weight: 600;
            color: black;
        }

        .popup-proposal-footer {
            font-size: 0.7rem;
            color: #555555;
            display: flex;
            justify-content: space-between;
        }

        /* Contetor do Logout com a barra preta separadora em cima */
        .logout-container {
            flex-shrink: 0;
            padding-top: 1rem;
            margin-top: 0.5rem;
            border-top: 2px solid black; /* Linha preta separadora */
            background: white;
        }

        .logout-btn {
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
    `;
    document.head.appendChild(style);

    // 2. Injetar a estrutura HTML do Pop-up no corpo da página
    const popupHtml = `
        <div class="account-popup-overlay" id="accountPopupOverlay">
            <div class="account-popup-card">
                <!-- Cabeçalho fixo com o Título e o X -->
                <div class="popup-header">
                    <h2 class="popup-title">YOUR PROPOSALS</h2>
                    <button class="popup-close-btn" id="popupCloseBtn">&times;</button>
                </div>

                <!-- Conteúdo com scroll -->
                <div class="popup-scroll-content">
                    <div>
                        <div class="popup-section-title">TO SUPPORT</div>
                        <div class="popup-proposal-card">
                            <div class="popup-proposal-title">PROPOSAL TITLE</div>
                            <div class="popup-proposal-footer">
                                <span>Ends in 5 days - 24 november</span>
                                <span>20 supports</span>
                            </div>
                        </div>
                    </div>

                    <div>
                        <div class="popup-section-title">ACCEPTED (ON VOTING...)</div>
                        <div class="popup-proposal-card">
                            <div class="popup-proposal-title">PROPOSAL TITLE</div>
                            <div class="popup-proposal-footer">
                                <span>Ends in 5 days - 24 november</span>
                                <span>5 votes in favor<br>14 votes against</span>
                            </div>
                        </div>
                    </div>

                    <div>
                        <div class="popup-section-title">CONFIRMED</div>
                        <div class="popup-proposal-card success">
                            <div class="popup-proposal-title">PROPOSAL TITLE</div>
                            <div class="popup-proposal-footer">
                                <span>Ends in 5 days - 24 november</span>
                            </div>
                        </div>
                    </div>

                    <div>
                        <div class="popup-section-title">CANCELLED AND REJECTED</div>
                        <div style="display: flex; flex-direction: column; gap: 0.5rem;">
                            <div class="popup-proposal-card danger">
                                <div class="popup-proposal-title">PROPOSAL TITLE</div>
                                <div class="popup-proposal-footer">
                                    <span>Ends in 5 days - 24 november</span>
                                </div>
                            </div>
                            <div class="popup-proposal-card">
                                <div class="popup-proposal-title" style="color: #888;">PROPOSAL TITLE</div>
                                <div class="popup-proposal-footer" style="color: #888;">
                                    <span>Ends in 5 days - 24 november</span>
                                    <span>5 supports</span>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- Botão de LOG OUT com a barra preta por cima -->
                <div class="logout-container">
                    <button class="logout-btn" type="button" onclick="window.location.href='login.html'">LOG OUT</button>
                </div>
            </div>
        </div>
    `;
    document.body.insertAdjacentHTML('beforeend', popupHtml);

    // 3. Lógica de Abrir e Fechar
    const accountBtn = document.querySelector('button.header-btn[aria-label="Account"]');
    const popupOverlay = document.getElementById('accountPopupOverlay');
    const closeBtn = document.getElementById('popupCloseBtn');

    if (accountBtn) {
        accountBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            popupOverlay.classList.add('active');
        });
    }

    if (closeBtn) {
        closeBtn.addEventListener('click', () => {
            popupOverlay.classList.remove('active');
        });
    }

    // Fechar ao clicar fora do cartão (no fundo escuro)
    popupOverlay.addEventListener('click', (e) => {
        if (e.target === popupOverlay) {
            popupOverlay.classList.remove('active');
        }
    });
});