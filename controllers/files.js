const fs = require("fs/promises");
const fsSync = require("fs");
const path = require("path");
const parseMyPdf = require("../helpers/parseInvoice");
const XLSX = require("xlsx");
const Product = require("../models/item");
const Marketplaces = require("../models/marketplaces");
const TmpTables = require("../models/tmpTables");
const Media = require("../models/media");
const { generateFeed } = require("../helpers/zakupka");
const { generateFeedsForMarketplaces } = require("../helpers/feedGenerator");
const { createXml } = require("../helpers/googleAdsFeedGenerator");
const sendTelegramMessage = require("../helpers/sendTelegramMessage");
const { default: axios } = require("axios");
const { google } = require("googleapis");

function read(workbook) {
  const sheetName = workbook.SheetNames[0];
  const sheet = workbook.Sheets[sheetName];
  const range = XLSX.utils.decode_range(sheet["!ref"]);
  const headers = [];
  for (let col = range.s.c; col <= range.e.c; col++) {
    const cellAddress = XLSX.utils.encode_cell({ r: range.s.r, c: col });
    const cell = sheet[cellAddress];
    headers.push(cell ? cell.v : `Column${col}`);
  }

  const data = [];
  for (let row = range.s.r + 1; row <= range.e.r; row++) {
    const rowData = {};
    let emptyRow = true;

    for (let col = range.s.c; col <= range.e.c; col++) {
      const cellAddress = XLSX.utils.encode_cell({ r: row, c: col });
      const cell = sheet[cellAddress];

      if (cell && cell.v !== undefined) {
        rowData[headers[col - range.s.c]] = cell.v;
        emptyRow = false;
      } else {
        rowData[headers[col - range.s.c]] = null;
      }
    }

    if (!emptyRow) data.push(rowData);
  }

  return data;
}

async function uploadInvoice(req, res, next) {
  const filePath = req.file.path;

  try {
    const invoice = await parseMyPdf(filePath);
    res.status(200).send({ invoice });
  } catch (error) {
    next(error);
  } finally {
    try {
      await fs.unlink(filePath);
      console.log("Временный файл удалён:", filePath);
    } catch (unlinkErr) {
      console.warn("Не удалось удалить файл:", filePath, unlinkErr.message);
    }
  }
}

async function uploadAdStatistic(req, res) {
  if (req?.user.user.role !== 'owner') {
    res.status(200).send({ message: 'no acces' });
    return;
  }

  try {
    const filePath = req.file.path;
    const workbook = XLSX.readFile(filePath);
    const rows = read(workbook);

    if (Object.keys(rows[0]).some(f => f.includes('Column')) || Object.keys(rows[1]).some(f => f.includes('Column'))) {
      res.status(200).send({ message: 'файл не соответствует шаблону' });
      await fs.unlink(filePath);
      console.log("Временный файл удалён:", filePath);
      return;
    }

    const neededKeys = [
      'Изображение',
      'Название',
      'Идентификатор позиции',
      'Расходы',
      'Код валюты',
      'Коэфф. конверсии'
    ];

    const filteredData = rows.map(item =>
      Object.fromEntries(
        neededKeys.map(key => [key, item[key]])
      )
    );

    const table = await TmpTables.create({ rows: filteredData, status: "processing", createdAt: new Date(), expiresAt: new Date(Date.now() + 5 * 60 * 1000) });
    await fs.unlink(filePath);
    res.status(200).send({ message: 'OK', table: {_id: table._id, rows: filteredData.splice(0, 10),} });
  } catch(err) {
    console.log(err);
    res.status(200).send({ message: 'something went wrong' });
  }
}

async function saveAdStatistic(req, res) {
  if (req?.user?.user.role !== 'owner' || !req?.body?._id) {
    return;
  }

  try {
    const draft = await TmpTables.findById(req.body._id);

    if (!draft) {
      res.status(200).send({message: 'something went wrong'});
      await sendTelegramMessage('Импорт статистики отменен, файл не найден.', req?.user?.user.chatId);
      return;
    } else if (draft.status !== 'processing') {
      return;
    }

    await TmpTables.findByIdAndUpdate(req.body._id, { status: 'confirmed' })
    res.status(200).send({message: 'Обработка файла начата, результат отправлю в телеграм.'});

    const { data } = await axios.get('https://api.monobank.ua/bank/currency');
    const findRate = (codeA, codeB) =>
      data.find( item =>
          item.currencyCodeA === codeA &&
          item.currencyCodeB === codeB
      );
    function normalize(num) {
        return Math.round((num + Number.EPSILON) * 100) / 100
    }
    const eur = findRate(978, 980); // EUR → UAH
    const eurSell = normalize(eur?.rateSell) || normalize(eur?.rateCross);

    let count = 0;

    for (const row of draft.rows) {
      if (!row['Расходы'] || row['Расходы'] === 0) continue;

      const article = row['Идентификатор позиции'].split('-')[0].toUpperCase();

      await Product.findOneAndUpdate({ article }, { 'statistic.adCost': Number(row['Расходы']*eurSell).toFixed(2) });
      count ++;
    }

    await sendTelegramMessage(`Импорт рекламной статистики завершен, обработано ${count} артикулов.`, req?.user?.user.chatId);
    return;
  } catch(err) {
    console.log(err);
  }
}

async function downloadBrokerTable(req, res, next) {
  try {
    const doc = req.body.data.values;

    const data = await Promise.all(
      doc.map(async (item) => {
        if (item.article !== "") {
          const product = await Product.findOne({article: item.article,}).exec();

          return {
            "Поз. в рахунку": item?.position || '',
            Art: item.article,
            "назва товару на німецькій мові": product?.name?.DE || "",
            "назва товару на українській мові": product?.name?.UA || "",
            L: product?.dimensions?.length || "",
            B: product?.dimensions?.width || "",
            H: product?.dimensions?.height || "",
            "Об’єм": Math.round(Number(product?.dimensions?.length * product?.dimensions?.width * product?.dimensions?.height * 0.000001) * 1000) / 1000 || '',
            "Об’єм загальний": Math.round(Number(product?.dimensions?.length * product?.dimensions?.width * product?.dimensions?.height * 0.000001 * item.count) * 1000) /1000 || '',
            "Кількість в шт": item.count,
            "Ціна за шт в € без  ндс": item.price || '',
            "Ціна взагалі": Number(item.price) * Number(item.count) || "",
            "кг/шт": product?.dimensions?.weight || "",
            "Общий вес":
              Number(product?.dimensions?.weight) * Number(item.count) || "",
            "країна виробництва для ВМД": "Китай",
            "Код УКТ ВЄД": product?.zoltarifNumber || "",
            Мито: "",
            "Торговельна марка": product?.brand || "",
            "Виробник для єлектронного инвойсу": product?.brand === "Puig" ? product?.brand : "Motea GmbH",
            "Invoice #": req.body.data?.invoiceName || "",
            link: product?.linkInMotea || "",
          };
        } else {
          return {};
        }
      })
    );

    const worksheet = XLSX.utils.json_to_sheet(data);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Sheet1");

    // Gen buffer
    const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });

    // Send file
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="Zoll_Vulpes_Motea.xlsx"`
    );
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.send(buffer);
  } catch (error) {
    console.log(error);
    next(error);
  }
}

async function getXmlToZakupka(req, res) {
  try {
    const filePath = path.join(__dirname, "../", "public", "xml", "zakupka.xml");

    try {
      await fs.access(filePath);
    } catch {
      await generateFeed();
    }

    res.status(200).sendFile(filePath);
  } catch (err) {
    console.log(err);
    res.status(500).send({ message: err.message });
  }
}

async function getXmlFromId(req, res) {
  const { id } = req.params;
  if (!id) {
    res.status(500).send({ message: 'Id not found' });
    return;
  }

  try {
    const marketplace = await Marketplaces.findById({ _id: id }).lean();
    const xmlPath = path.join(__dirname, "../", "public", "xml", `${marketplace.name.toLowerCase()}.xml`);

    try {
      await fs.access(xmlPath);
    } catch {
      await generateFeedsForMarketplaces();
    }

    res.status(200).sendFile(xmlPath);
  } catch(err) {
    console.log(err)
    res.status(500).send({ message: 'Something went wrong.' });
  }
}

async function getXmlToGMC(req, res) {
  const { id } = req.params;
  if (!id) {
    res.status(500).send({ message: 'Id not found' });
    return;
  }

    try {
    const xmlPath = path.join(__dirname, "../", "public", "xml", `${id}.xml`);

    try {
      await fs.access(xmlPath);
    } catch {
      await createXml();
    }

    res.status(200).sendFile(xmlPath);
  } catch(err) {
    console.log(err)
    res.status(500).send({ message: 'Something went wrong.' });
  }
}

async function getAllMediaFiles(req, res) {
  function parseFilter(string) {
    const query = {};
    if (string.includes('translated')) {
      query.translated = { $exists: true, $nin: [null, ''] }
    }
    if (string.includes('not_translated')) {
      query.translated = { $in: [null, ""] }
    }
    if (string.includes('id')) {
      const arr = string.split(", ");
      query._id = arr[1];
    }

    return query;
  }

  const page = parseInt(req.query?.page) || 1;
  const limit = parseInt(req.query?.limit) || 20;
  const filter = parseFilter(req.query?.filter || '');
  const skip = (page - 1) * limit;

  try {
    const [files, total] = await Promise.all([
      Media.find(filter).sort({ _id: 1 }).skip(skip).limit(limit).exec(),
      Media.countDocuments(filter),
    ]);

    const totalPages = Math.ceil(total / limit);

    return res.status(200).json({
      files,
      pagination: {
        total,
        totalPages,
        currentPage: page,
        pageSize: limit,
      },
    });
  } catch(err) {
    console.log(err);
  }
}

async function uploadMedia(req, res, next) {
  const filePath = req.file.path;
  const { user } = req.user;
  const { _id, name } = req.body;
  console.log(_id)

  try {
    if (!user?.oauthRefreshToken) {
      throw new Error('invalid_grant')
    }
    if (req?.file?.mimetype !== 'application/pdf') {
      throw new Error('.pdf files only');
    }
    if (!_id) {
      throw new Error('id is required')
    }

    const target = await Media.findById(_id);

    if (!target) {
      throw new Error('a file with this ID was not found')
    }

    const oauth2Client = new google.auth.OAuth2(
      process.env.OAUTH_CLIENT_ID,
      process.env.OAUTH_CLIENT_SECRET,
      'https://developers.google.com/oauthplayground'
    );

    oauth2Client.setCredentials({
      refresh_token: user?.oauthRefreshToken,
    });

    const drive = google.drive({ version: 'v3', auth: oauth2Client, });
    const rootFolderId = process.env.MEDIA_FILES_DRIVE;

    const newFile = await drive.files.create({
      requestBody: {
        name: name.replace('.pdf', ''),
        parents: [rootFolderId],
      },
      media: {
        mimeType: 'application/pdf',
        body: fsSync.createReadStream(filePath),
      },
      fields: 'id',
    });

    // console.log('newFile-Data - documentId -', newFile.data);
    // console.log('newFile-Data - FILE -', name.replace('.pdf', ''));

    await Media.findByIdAndUpdate(_id, { translated: `https://drive.google.com/file/d/${newFile.data.id}/view?usp=sharing`, translatedName: name.replace('.pdf', '') })
    res.status(200).send({ message: 'file saved' });
  } catch(err) {
    console.log(err);
    next(err);
  } finally {
    await fs.unlink(filePath);
    console.log('tmp file deleted')
  }
}

async function removeFileTranslate(req, res, next) {
  const { user } = req.user;
  if (!['owner', 'manager'].includes(user?.role)) {
    throw new Error('you dont have an access');
  }
  const { _id } = req.body;
  if (!_id) {
    throw new Error('id is required');
  }

  try {
    const target = await Media.findById(_id);
    if (!target || !target?.translated) {
      throw new Error('a translated file with this id was not found');
    }

    const fileId = target.translated.match(/\/file\/d\/([^/]+)/)?.[1];

    if (!fileId) {
      throw new Error('Некорректная ссылка Google Drive');
    }

    const oauth2Client = new google.auth.OAuth2(
      process.env.OAUTH_CLIENT_ID,
      process.env.OAUTH_CLIENT_SECRET,
      'https://developers.google.com/oauthplayground'
    );

    oauth2Client.setCredentials({
      refresh_token: user?.oauthRefreshToken,
    });

    const drive = google.drive({ version: 'v3', auth: oauth2Client, });
    await drive.files.update({
      fileId,
      requestBody: { trashed: true },
    });

    target.translated = null;
    await target.save();

    res.status(200).send({ message: 'file translate trashed' })
  } catch(err) {
    console.log(err);
    next(err);
  }
}

module.exports = { 
  uploadMedia,
  getXmlToGMC,
  getXmlFromId, 
  uploadInvoice, 
  getXmlToZakupka, 
  saveAdStatistic,
  getAllMediaFiles,
  uploadAdStatistic,
  downloadBrokerTable,
  removeFileTranslate, };
