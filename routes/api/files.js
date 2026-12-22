const express = require("express");
// const path = require("path");
const { generateFeed } = require("../../helpers/zakupka");

const filesController = require("../../controllers/files");
const { upload } = require("../../middlewares/upload");
const isAuth = require("../../middlewares/isAuth");

const router = express.Router();

router.post("/invoiceParser", isAuth, upload.single("invoice"), filesController.uploadInvoice);
router.post("/download-table-for-broker", isAuth, filesController.downloadBrokerTable);
router.post("/upload-ad-stats", isAuth, upload.single("file"), filesController.uploadAdStatistic);
router.post("/save-ad-stats", isAuth, filesController.saveAdStatistic);
router.get("/zakupka.xml", filesController.getXmlToZakupka);
router.get("/feed-xml/:id", filesController.getXmlFromId);
router.get("/feed-gmc/:id", filesController.getXmlToGMC);
router.get("/update-zakupka", async (req, res) => { await generateFeed(); res.status(200).send('ok');});
router.get("/all-media-files", isAuth, filesController.getAllMediaFiles);
router.post("/upload-media-file", isAuth,  upload.single("file"), filesController.uploadMedia);
router.post("/remove-file-translate", isAuth, filesController.removeFileTranslate);

module.exports = router;