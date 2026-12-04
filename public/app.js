const exploreBtn = document.getElementById("exploreBtn");
const chatBtn = document.getElementById("chatBtn");
const statusMessage = document.getElementById("statusMessage");

function showMessage(message) {
  statusMessage.textContent = message;
}

exploreBtn.addEventListener("click", () => {
  showMessage("Welcome to Galaxy! Your world is waiting.");
});

chatBtn.addEventListener("click", () => {
  showMessage("Galaxy Chats is coming soon!");
});

// Connect to the Galaxy real-time server.
const socket = io();

socket.on("connect", () => {
  console.log("Connected to Galaxy server.");
});

socket.on("disconnect", () => {
  console.log("Disconnected from Galaxy server.");
});
