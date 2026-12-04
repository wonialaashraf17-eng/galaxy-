const exploreBtn = document.getElementById("exploreBtn");
const chatBtn = document.getElementById("chatBtn");
const welcome = document.querySelector(".welcome");

function showScreen(title, message) {
  welcome.innerHTML = `
    <button id="backBtn" class="secondary">← Back</button>
    <p class="eyebrow">GALAXY</p>
    <h1>${title}</h1>
    <p>${message}</p>
  `;

  document.getElementById("backBtn").addEventListener("click", () => {
    window.location.reload();
  });
}

exploreBtn.addEventListener("click", () => {
  showScreen(
    "Explore Galaxy",
    "Your Galaxy feed will appear here. Video sharing is the next feature to build."
  );
});

chatBtn.addEventListener("click", () => {
  showScreen(
    "Galaxy Chats",
    "Your conversations will appear here. Messaging is the next feature to build."
  );
});

// Connect only if the Socket.IO client is available.
if (typeof io === "function") {
  const socket = io();

  socket.on("connect", () => {
    console.log("Connected to Galaxy server.");
  });

  socket.on("disconnect", () => {
    console.log("Disconnected from Galaxy server.");
  });
}
