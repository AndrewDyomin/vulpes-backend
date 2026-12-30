const express = require("express");
const logger = require("morgan");
const cors = require("cors");
const path = require("node:path");
const http = require("node:http");
const { Server } = require("socket.io");

require("./db");
require("./helpers/scheduledActions");

const authRoutes = require("./routes/api/auth");
const usersRoutes = require("./routes/api/users");
const productsRoutes = require("./routes/api/products");
const ordersRoutes = require('./routes/api/orders');
const inventoryCheckRoutes = require('./routes/api/inventoryCheck');
const ReceiveRoutes = require('./routes/api/receive');
const TelegramRoutes = require('./routes/api/telegram');
const FilesRoutes = require('./routes/api/files');
const StatisticRoutes = require('./routes/api/stat');
const PuigRoutes = require('./routes/api/puig');
const MarketplacesRoutes = require('./routes/api/marketplaces');
const LeversRoutes = require('./routes/api/levers');
const NovaPoshtaRoutes = require('./routes/api/novaPoshta');
const KnowledgeRoutes = require('./routes/api/knowledge');
const ShelvesRoutes = require('./routes/api/shelves');
const isAuth = require("./middlewares/isAuth");

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

const formatsLogger = app.get("env") === "development" ? "dev" : "short";

app.use("/avatars", express.static(path.join(__dirname, "public", "avatars")));
app.use(logger(formatsLogger));
app.use(cors());
app.use(express.json());

app.use("/auth", authRoutes);
app.use("/users", isAuth, usersRoutes);
app.use("/products", productsRoutes);
app.use("/orders", ordersRoutes);
app.use("/inventory-check", isAuth, inventoryCheckRoutes);
app.use("/receive-products", isAuth, ReceiveRoutes);
app.use("/files", FilesRoutes);
app.use("/webhook", TelegramRoutes);
app.use("/stat", isAuth, StatisticRoutes);
app.use("/puig-api", isAuth, PuigRoutes);
app.use("/marketplaces", isAuth, MarketplacesRoutes);
app.use("/levers", LeversRoutes);
app.use("/nova-poshta", NovaPoshtaRoutes);
app.use("/knowledge", isAuth, KnowledgeRoutes);
app.use("/shelves", isAuth, ShelvesRoutes);


app.use((req, res) => {
  res.status(404).json({ message: "Not found" });
});

app.use((err, req, res, next) => {
  res.status(500).json({ message: err.message });
});

io.on("connection", (socket) => {
    // console.log("Socket connected:", socket.id);

    socket.on("joinTask", (taskId) => {
        socket.join(taskId);
    });

    socket.on("disconnect", () => {
        // console.log("Socket disconnected:", socket.id);
    });
});

app.set("io", io);

module.exports = server;
