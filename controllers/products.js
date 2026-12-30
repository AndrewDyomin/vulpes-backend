const axios = require('axios');
const cheerio = require("cheerio");
// const xml2js = require('xml2js');
const ExcelJS = require("exceljs");
const Product = require("../models/item");
const Categories = require("../models/categories");
// const MoteaProduct = require("../models/moteaItem");
const User = require("../models/user");
const MoteaItem = require("../models/moteaItem");
const Bikes = require("../models/bikes");
const PurchaseRequest = require("../models/purchaseRequest");
const Media = require("../models/media");
const mongoose = require("mongoose");
const fs = require("fs");
const path = require("path");
const { fork } = require("child_process");
const { google } = require("googleapis");
const sendTelegramFile = require("../helpers/sendTelegramFile");
const sendTelegramMessage = require("../helpers/sendTelegramMessage");
const updateSheets = require("../helpers/updateSheets");
const { translateService } = require('./puig');
const PuigArticles = require('../models/puigArticles');
const puigProducts = require('../models/puigProducts');
const { takeOffTheShelf } = require('./shelves');
const getMoteaFeedItem = require("../helpers/getMoteaFeedItem");
const chatId = process.env.ADMIN_CHAT_ID;
const DB_MOTEA_FEED_URI = process.env.DB_MOTEA_FEED_URI;
const MAIN_DB_URI = process.env.DB_URI;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getToken() {
  const user = await User.findOne({ name: "horoshop" }).exec();
  const { email, chatId, token, _id } = user;
  const now = new Date();
  let result;
  const diff = now - token[0];

  if (diff < 500000) {
    result = token[1];
  } else {
    const { data } = await axios.post("https://vulpes.com.ua/api/auth/", {
      login: email,
      password: chatId,
    });
    await User.findByIdAndUpdate(_id, { token: [now, data.response.token] });
    result = data.response.token;
  }

  return result;
}

async function getAll(req, res, next) {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const inStockFilter = req?.query?.stockfilter === 'true' ? { quantityInStock: { $gte: 1 } } : {};
    const sort = req?.query?.sort === 'availability' ? { quantityInStock: -1 } : {};
    const targetBike = { brand: req?.query?.brand, model: req?.query?.model, year: req?.query?.year };

    if (Object.values(targetBike).every(v => v !== "")) {
      inStockFilter.bikeList = {
        $elemMatch: {
          make: targetBike.brand,
          model: targetBike.model,
          year: Number(targetBike.year),
        }
      }
    }

    const skip = (page - 1) * limit;
    const isAuthorized = req?.headers?.isAuth;
    const fields = isAuthorized ? {} : { 
      article: 1, 
      brand: 1, 
      price: 1, 
      oldPrice: 1, 
      images: 1, 
      color: 1, 
      name: 1, 
      description: 1, 
      availabilityInMotea: 1, 
      quantityInStock: 1 
    };

    const [products, total] = await Promise.all([
      Product.find(inStockFilter, fields).sort(sort).skip(skip).limit(limit).exec(),
      Product.countDocuments(inStockFilter),
    ]);

    const totalPages = Math.ceil(total / limit);

    return res.status(200).json({
      products,
      pagination: {
        total,
        totalPages,
        currentPage: page,
        pageSize: limit,
      },
    });
  } catch (error) {
    next(error);
  }
}

async function getAllBarcodes(req, res, next) {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 500;

    const skip = (page - 1) * limit;

    const [products, total] = await Promise.all([
      Product.find({}, { _id: 0, article:1, barcode: 1 }).skip(skip).limit(limit).exec(),
      Product.countDocuments(),
    ]);

    return res.status(200).json({ products });
  } catch (error) {
    next(error);
  }
}

async function getByBarcode(req, res, next) {
  const barcode = req.body.barcode;
  const isAuthorized = req?.headers?.isAuth;
  const fields = isAuthorized ? {} : { 
    article: 1, 
    brand: 1, 
    price: 1, 
    oldPrice: 1, 
    images: 1, 
    color: 1, 
    name: 1, 
    description: 1, 
    availabilityInMotea: 1, 
    quantityInStock: 1 
  };

  try {
    const product = await Product.findOne({ barcode }, fields).exec();

    if (!product) {
      res.status(404).send({ message: 'Product not found' });
      return;
    }

    return res.status(200).json({ product });
  } catch (error) {
    next(error);
  }
}

async function getByArticle(req, res, next) {
  const article = req.body.article;
  const isAuthorized = req?.headers?.isAuth;
  const fields = isAuthorized ? {} : { 
    article: 1, 
    brand: 1, 
    price: 1, 
    oldPrice: 1, 
    images: 1, 
    color: 1, 
    name: 1, 
    description: 1, 
    availabilityInMotea: 1, 
    quantityInStock: 1 
  };

  try {
    let product = await Product.findOne({ article }, fields).exec();

    if (!product) {
      const ref = article.includes('-') ? article.split('-')[0] : article;
      const art = ref.slice(0, -1);
      const colorCode = ref.slice(-1);
      const targetArticle = await PuigArticles.findOne({ code: art, "colour.code": colorCode }, {code: 1, colour: 1, product: 1}).lean();
      if (!targetArticle) {
        product = { 
          article,
          name: { 
            UA: 'не знайдено', 
            RU: 'не найдено' 
          },
          images: ['https://lh3.googleusercontent.com/d/12EQCWgYdZVfL_sTcX8AL1n479ValLi24?authuser=0']
        }
        return res.status(200).json({ product });
      }
      const targetProduct = await puigProducts.findOne({ id: targetArticle.product.id}, {titleRu: 1, titleUk: 1}).lean();
      product = { 
        name: { 
          UA: `${targetProduct.titleUk} ${targetArticle.colour.description} Puig(${targetArticle.code}${targetArticle.colour.code})`, 
          RU: `${targetProduct.titleRu} ${targetArticle.colour.description} Puig(${targetArticle.code}${targetArticle.colour.code})` 
        },
      }
    }

    return res.status(200).json({ product });
  } catch (error) {
    next(error);
  }
}

async function search(req, res, next) {
  try {
    const escapeRegex = (text) =>
      text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const value = escapeRegex(req.body.value?.trim() || "");
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const inStockFilter = req?.body?.filter?.inStock ? { quantityInStock: { $gte: 1 } } : {};
    const skip = (page - 1) * limit;
    const sort = req?.body?.sort === 'availability' ? { quantityInStock: -1 } : {};
    const targetBike = req?.body?.targetBike;
    const brand = targetBike?.brand || null;
    const model = targetBike?.model || null;
    const year = targetBike?.year || null;

    if (brand && model && year) {
      inStockFilter.bikeList = {
        $elemMatch: {
          make: brand,
          model: model,
          year: Number(year),
        }
      }
    }

    let query = { article: { $regex: value, $options: "i" }, ...inStockFilter };
    const isAuthorized = req?.headers?.isAuth;
    const fields = isAuthorized ? {} : { 
      article: 1, 
      brand: 1, 
      price: 1, 
      oldPrice: 1, 
      images: 1, 
      color: 1, 
      name: 1, 
      description: 1, 
      availabilityInMotea: 1, 
      quantityInStock: 1 
    };

    let [products, total] = await Promise.all([
      Product.find(query, fields).sort(sort).skip(skip).limit(limit),
      Product.countDocuments(query),
    ]);

    if (products?.length < 1) {
      query = { "name.UA": { $regex: value, $options: "i" }, ...inStockFilter };

      [products, total] = await Promise.all([
        Product.find(query, fields).sort(sort).skip(skip).limit(limit),
        Product.countDocuments(query),
      ]);
    }

    const totalPages = Math.ceil(total / limit);

    return res.status(200).json({
      products,
      pagination: {
        total,
        totalPages,
        currentPage: page,
        pageSize: limit,
      },
    });
  } catch (error) {
    next(error);
  }
}

async function sendAvailabilityTable(req, res, next) {
  const BATCH_SIZE = 5000;

  const { user } = req.user;

  if (!user.chatId) {
    return res
      .status(200)
      .send({ message: "you don’t have a chat with the bot in telegram" });
  }
  if (user.role !== "owner") {
    return res.status(200).send({ message: "you don’t have access" });
  }

  try {
    const fileName = `availability-${Date.now()}.xlsx`;
    const filePath = path.join(__dirname, "..", "tmp", fileName);

    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      filename: filePath,
    });
    const worksheet = workbook.addWorksheet("Наличие");

    worksheet.columns = [
      { header: "Артикул", key: "article", width: 25 },
      { header: "Фид", key: "availabilityInMotea", width: 15 },
      { header: "Склад", key: "quantityInStock", width: 15 },
      { header: "Наличие", key: "availability", width: 15 },
    ];

    const total = await Product.countDocuments();
    const totalBatches = Math.ceil(total / BATCH_SIZE);

    for (let i = 0; i < totalBatches; i++) {
      const products = await Product.find({}, {article: 1, availabilityInMotea: 1, quantityInStock: 1})
        .skip(i * BATCH_SIZE)
        .limit(BATCH_SIZE)
        .lean()
        .exec();

      for (const product of products) {
        worksheet
          .addRow({
            article: product.article,
            availabilityInMotea: product.availabilityInMotea || "",
            quantityInStock: product.quantityInStock || "",
            availability:
              product.quantityInStock > 0
                ? "В наявності"
                : product.availabilityInMotea === "in stock"
                ? "Доставка 10-18 днів"
                : "Немає в наявності",
          })
          .commit();
      }
    }

    await worksheet.commit();
    await workbook.commit();

    await sendTelegramFile(filePath, "Таблица наличия", user.chatId);
    fs.unlinkSync(filePath);

    return res
      .status(200)
      .send({ message: "the table will be sent to your telegram" });
  } catch (error) {
    next(error);
  }
}

async function updatePromBase(req, res, next) {
  try {
    console.log("Update PromBase started...");

    const client = new google.auth.JWT(
      process.env.GOOGLE_CLIENT_EMAIL,
      null,
      process.env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, "\n"),
      ["https://www.googleapis.com/auth/spreadsheets"]
    );
    await client.authorize();

    const sheets = google.sheets({ version: "v4", auth: client });
    const spreadsheetId = "1yAU2eYr4CUg7V8Y7EJ6nYB7nOvoJyMd3adZTZHWAKVU";

    const cursor = Product.find({ quantityInStock: { $gt: 0 } })
      .lean()
      .cursor();
    let rowsA = [];
    let rowsI = [];
    let rowsM = [];

    for await (const product of cursor) {
      if (product?.marketplaces && product?.marketplaces?.prom === false) continue;
      const price = product.price.UAH;
      rowsA.push([String(product.article)]);
      rowsI.push([price, "UAH", "шт."]);
      rowsM.push(["!", product.quantityInStock]);
    }

    const ranges = ["Лист1!A2:A", "Лист1!I2:K", "Лист1!M2:N"];
    const rowsArr = [rowsA, rowsI, rowsM];

    for (let i = 0; i < 3; i++) {
      await sheets.spreadsheets.values.clear({
        spreadsheetId,
        range: ranges[i],
      });
      await updateSheets(sheets, spreadsheetId, ranges[i], rowsArr[i]);
      rowsArr[i] = null;
    }

    rowsA = null;
    rowsI = null;
    rowsM = null;
    console.log("Prom base table updated...");

    await new Promise((resolve) => setTimeout(resolve, 60000));

    const parseCell = (cell) =>
      !cell || cell === "0" ? "" : parseFloat(cell.replace(",", "."));

    const sourceId = spreadsheetId;
    const targetId = "1fmGFTYbCZWn0I3K1-5BWd6nrTImytpyvRhW0Ufz53cw";
    let startRow = 1;
    const chunkSize = 500;
    const noIdItems = [];

    await sheets.spreadsheets.values.clear({
      spreadsheetId: "1fmGFTYbCZWn0I3K1-5BWd6nrTImytpyvRhW0Ufz53cw",
      range: "Лист1!A1:BB",
    });

    while (true) {
      const endRow = startRow + chunkSize - 1;
      const range = `Лист1!A${startRow}:BB${endRow}`;

      const { data } = await sheets.spreadsheets.values.get({
        spreadsheetId: sourceId,
        range,
      });

      const rows = data.values || [];
      if (rows.length === 0) break;

      if (rows.every((row) => !row[0] || row[0].trim() === "")) {
        break;
      }

      const toWrite = rows.map((row, index) => {
        if (row[17] === '') {
          noIdItems.push(row[0])
        }
        if (startRow === 1 && index === 0) return row;
        row[8] = row[23] === "" ? row[8] : Math.round(Number(row[8] * 1.176));
        row[37] = parseCell(row[37]);
        row[38] = parseCell(row[38]);
        row[39] = parseCell(row[39]);
        row[40] = parseCell(row[40]);
        return row;
      });

      await updateSheets(sheets, targetId, range, toWrite);

      startRow = endRow + 1;
    }

    console.log("Prom base MIRROR updated");
    if (noIdItems.length > 0) {
      sendTelegramMessage(`Удали дубли в Проме. Я нашел артикулы без ID: ${noIdItems.join(', ')}.`, chatId)
    }

    if (res) {
      return res.status(200).send({ message: "Prom base MIRROR updated" });
    }
  } catch (err) {
    console.error(`Ошибка обновления базы Прома: ${err.message}`);
    sendTelegramMessage(
      `Ошибка обновления базы Прома: ${err.message}`,
      chatId
    );
  }
}

async function compareYear (req, res, next) {

  if (!req?.user?.user?.chatId || req?.user?.user?.chatId === '') {
    return res.status(200).send({ message: "you don't have chatid in our telegram bot" });
  }

  const batch = 1000;
  const total = await Product.countDocuments();       
  const totalBatches = Math.ceil(total / batch);
  let itemsWithYears = [];

  try {

    for (let i = 0; i < totalBatches; i++) {
      const products = await Product.find({})
        .skip(i * batch)
        .limit(batch)
        .lean()
        .exec();

      for(const product of products) {
        if (/\b\d{2}-\d{2}\b/.test(product?.name?.UA)) {
          itemsWithYears.push({article: product.article, name: product.name.UA})
        }
      }
    }

    await mongoose.disconnect();
    console.log("Disconnected from main DB");
    await mongoose.connect(DB_MOTEA_FEED_URI);
    console.log("Connected to Motea feed info DB");

    let allArticles = itemsWithYears.flatMap(item => [item.article, item.article + '-0']);

    let products = await MoteaItem.find({ article: { $in: allArticles } }).exec();

    let productMap = new Map(products.map(p => [p.article, p.name]));

    for (const item of itemsWithYears) {
      item.trueName = productMap.get(item.article + '-0') || productMap.get(item.article) || undefined;
    }

    allArticles = null;
    products = null;
    productMap = null;

    await mongoose.disconnect();
    console.log("Disconnected from Motea feed info DB");
    await mongoose.connect(MAIN_DB_URI);
    console.log("Connected to main DB");
    
    let wrongYears = [];

    for (const item of itemsWithYears) {
      if (item.name && item.trueName) {
        const year = item.name.match(/\b(\d{2})-(\d{2})\b/);
        const trueYear = item.trueName.match(/\b(\d{2})-(\d{2})\b/);
        if (year && trueYear && year[0] !== trueYear[0]) {
          item.fixedName = item.name.replace(year[0], trueYear[0]);
          wrongYears.push(item)
        }
      }
    }

    if (wrongYears.length > 0) {
      const fileName = `fixed-names.xlsx`;
      const filePath = path.join(__dirname, "..", "tmp", fileName);

      const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
        filename: filePath,
      });
      const worksheet = workbook.addWorksheet("Products");

      worksheet.columns = [
        { header: "Артикул", key: "article", width: 25 },
        { header: "Исправленное название", key: "fixedName", width: 35 },
        { header: "Название в базе", key: "name", width: 35 },
        { header: "Название у МОТЕА", key: "trueName", width: 35 },
      ];

      for (const product of wrongYears) {
        worksheet
          .addRow({
            article: product.article,
            fixedName: product.fixedName || "",
            name: product.name || "",
            trueName: product.trueName || "",
          })
          .commit();
      }

      await worksheet.commit();
      await workbook.commit();

      await sendTelegramFile(filePath, "Таблица с исправленными названиями", req.user.user.chatId);
      fs.unlinkSync(filePath);
    }
    
    const count = wrongYears.length
    itemsWithYears = null;
    wrongYears = null;
    if (count > 0) {
      return res.status(200).send({ message: `Found ${count} wrong names. The table will be sent to your telegram.` });
    } else {
      return res.status(200).send({ message: "invalid years not found" });
    }
  } catch(error) {
    console.log(error);
    return res.status(200).send({ message: error });
  }
}

async function updateProduct (req, res) {
  const { _id, ...updateFields } = req.body.data;
  try {
    const update = await Product.findByIdAndUpdate( _id, { $set: updateFields }, { new: true } ).exec();
    res.status(200).send({ message: 'product updated', update });
  } catch(err) {
    console.log(err)
    res.status(500).json({ message: err });
  }
}

// async function getProductFromSheets (article, spreadsheetId) {
//   const client = new google.auth.JWT(
//     process.env.GOOGLE_CLIENT_EMAIL,
//     null,
//     process.env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, "\n"),
//     ["https://www.googleapis.com/auth/spreadsheets"]
//   );
//   await client.authorize();

//   const sheets = google.sheets({ version: "v4", auth: client });
//   const range = `old base!A1:BE`;

//   const { data } = await sheets.spreadsheets.values.get({
//     spreadsheetId,
//     range,
//   });

//   const targetRow = data.values.find(row => row[0] === article)
  
//   if (targetRow) {
//     return { name: { RU: targetRow[1], UA: targetRow[2] }, description: { RU: targetRow[5], UA: targetRow[6] } };
//   } else {
//     return undefined;
//   }
// }

async function getProductTranslate (req, res) {
  const body = req.body;
  const token = await getToken();
  const name = { RU: body.name?.RU || '', UA: body.name?.UA || '' };
  const description = { RU: body.description?.RU || '', UA: body.description?.UA || '' };

  try {
    const { data } = await axios.post("https://vulpes.com.ua/api/catalog/export/",
      {
        expr: {
          article: [body.article],
        },
        includedParams: ["title", "description"],
        token: token,
      },
    );

    const products = data.response.products;

    if (products.length > 0 && products[0].article === body.article) {
      if (name.RU === '' && products[0].title.ru !== '') {
        name.RU = products[0].title.ru;
      }
      if (name.UA === '' && products[0].title.ua !== '') {
        name.UA = products[0].title.ua;
      }
      if (description.RU === '' && products[0].description.ru !== '') {
        description.RU = products[0].description.ru;
      }
      if (description.UA === '' && products[0].description.ua !== '') {
        description.UA = products[0].description.ua;
      }
    }

    // if (name.RU === '' || name.UA === '' || description.RU === '' || description.UA) {
    //   const target = await getProductFromSheets(body.article, '1yAU2eYr4CUg7V8Y7EJ6nYB7nOvoJyMd3adZTZHWAKVU');
    //   if (target) {
    //     if (name.RU === '' && target.name.RU !== '') {
    //       name.RU = target.name.RU;
    //     }
    //     if (name.UA === '' && target.name.UA !== '') {
    //       name.UA = target.name.UA;
    //     }
    //     if (description.RU === '' && target.description.RU !== '') {
    //       description.RU = target.description.RU;
    //     }
    //     if (description.UA === '' && target.description.UA !== '') {
    //       description.UA = target.description.UA;
    //     }
    //   }
    // }

    if (name.RU === '' || name.UA === '') {
      // const moteaTarget = await MoteaProduct.findOne({ article: { $regex: body.article, $options: "i" } }).lean();
      const moteaTarget = await getMoteaFeedItem(body.article);
      if (moteaTarget) {
        const arr = await translateService(moteaTarget.name);
        name.RU = arr[0];
        name.UA = arr[1];
      }
    }

    res.status(200).send({ message: 'product translated', product: { name, description } });
  } catch(err) {
    console.log(err)
    res.status(500).json({ message: err });
  }
}

async function getBikes (req, res) {
  const { brand, filter } = req?.query;
  try {
    if (!brand || brand === '') {
      let query = {};
      if (filter === "leverAdapters") { 
        query = { 'models.leverAdapters': { $exists: true }, 'models.leverAdapters': true }; 
      };

      const bikes = await Bikes.find(query, { brand: 1 }).lean();
      const result = bikes.map(b => b.brand).sort();
      res.status(200).send(result);
    } else {
      if (filter === 'leverAdapters') {
        const [result] = await Bikes.aggregate([
          { $match: { brand } },
          {
            $project: {
              _id: 0,
              models: {
                $filter: {
                  input: '$models',
                  as: 'model',
                  cond: '$$model.leverAdapters',
                },
              },
            },
          },
        ]);

        res.status(200).send(result?.models ?? []);
      } else {
        const bikes = await Bikes.find({ brand }, { brand: 1, models: 1 }).lean();
        const [ models ] = bikes.map(b => b.models).sort();
        res.status(200).send(models);
      }
    }
  } catch(err) {
    console.log(err)
    res.status(200).send({message: 'error'});
  }
}

async function addToPurchaseRequest (req, res) {
  const { article } = req?.body;
  const result = {};

  if (article) {
    result.article = article.replace(/а/g, 'a').replace(/А/g, 'A');
    const target = await PurchaseRequest.findOne({ article: result.article }).lean();
    if (target) {
      res.status(200).send({ message: 'This product is alredy on the list.' })
      return;
    }
    const product = await Product.findOne({ article: result.article }, { name: 1, images: 1 }).lean();
    if (product?.name?.UA !== '') {
      result.name = product?.name?.UA;
    } else if (product?.name?.RU !== '') {
      result.name = product?.name?.RU;
    } else {
      result.name = '';
    }
    if (product?.images?.length > 0) {
      result.image = product.images[0];
    } else {
      result.image = 'https://lh3.googleusercontent.com/d/12EQCWgYdZVfL_sTcX8AL1n479ValLi24?authuser=0';
    }

    await PurchaseRequest.create(result);
    res.status(200).send({ message: 'Ok' })
  } else {
    res.status(500).send({ message: 'Article not found.' })
  }
}

async function removeFromPurchaseRequest (req, res) {
  const { _id, article } = req.body;
  if (_id) {
    await PurchaseRequest.findByIdAndDelete(_id).exec();
    res.status(200).send({ message: 'Ok' })
  } else if (article) {
    await PurchaseRequest.findOneAndDelete({ article }).exec();
    res.status(200).send({ message: 'Ok' })
  } else {
    res.status(500).send({ message: 'Article not found.' })
  }
}

async function getAllPurchaseRequests (req, res) {
  try {
    const array = await PurchaseRequest.find().lean();

    if (!array) {
      res.status(200).send({ array: [] });
    } else {
      res.status(200).send({ array });
    }
  } catch(err) {
    console.log(err)
    res.status(500)
  }
}

async function updateCategory (req, res) {
  if (!req?.body?._id) {
    res.status(400).send({ message: 'Bad request' })
    return;
  }
  try {
    const { _id, name, id, parentId, prom, promGroup, promCategory } = req?.body;
    if (prom && (promGroup || promCategory)) {
      await Categories.findByIdAndUpdate(_id, {
        ...(promGroup && { promGroup }),
        ...(promCategory && { promCategory }),
      });
    }
    
    res.status(200).send({ message: 'Ok' })
  } catch(err) {
    console.log(err)
    res.status(500).send({ message: 'Something went wrong' })
  }
}

async function getProductsFromSd (req, res) {
  const importProductsFromYML = path.join(__dirname, "../helpers", "insertSDProducts.js");
  res.status(200).send({ message: 'Products update started' })

  const child = fork(importProductsFromYML, [], {
    execArgv: ["--max-old-space-size=50"],
  });

  child.on("exit", async(code) => {
    console.log(`Проверка товаров в СД завершена с кодом ${code}`);
  });

  child.on("error", (err) => {
    console.error("Ошибка проверки товаров в СД:", err);
    sendTelegramMessage(
      `Ошибка при выполнении проверки товаров в СД: ${err}`,
      chatId,
    );
  });
}

async function chechSendedProducts(req, res) {
  try {
    const { data } = req.body;
    if (!data?.products?.length) return;

    for (const product of data.products) {
      if (product?.isComplect) {
        for (const item of product.complect) {
          await takeOffTheShelf(item.sku, item.count)
          sendTelegramMessage(`Sended: ${item.sku} - ${item.count}pcs.`, chatId);
        }
      } else {
        await takeOffTheShelf(product.sku, product.amount)
        sendTelegramMessage(`Sended: ${product.sku} - ${product.amount}pcs.`, chatId);
      }
    }

    res.status(200).send({ message: 'OK' });
  } catch(err) {
    console.log(err);
    res.status(500);
  }
}

async function getProductsWithMedia(req, res) {
  function parseFilter(string) {
    const query = { downloads: { $exists: true } };

    return query;
  }

  const page = parseInt(req.query?.page) || 1;
  const limit = parseInt(req.query?.limit) || 20;
  const filter = parseFilter(req.query?.filter || '');
  const skip = (page - 1) * limit;

  try {
    const [products, total] = await Promise.all([
      Product.find(filter, { article: 1, name: 1, images: 1, downloads: 1, downloadsAttached: 1, url: 1 }).sort({ _id: 1 }).skip(skip).limit(limit).exec(),
      Product.countDocuments(filter),
    ]);

    const totalPages = Math.ceil(total / limit);

    res.status(200).json({
      products,
      pagination: {
        total,
        totalPages,
        currentPage: page,
        pageSize: limit,
      },
    });
  } catch(err) {
    console.log(err);
    res.status(500).send({message: 'Something went wrong'})
  }
}

async function extractHtml(body) {
  const MAX_SIZE = 500_000; // 500 KB
  let size = 0;
  const chunks = [];

  for await (const chunk of body) {
    size += chunk.length;
    if (size > MAX_SIZE) break;
    chunks.push(chunk);
  }

  const html = Buffer.concat(chunks).toString("utf8");
  const $ = cheerio.load(html);
  const container = $(".files__list").first();
  // if (!container.length) return null;

  console.log("Контейнер на странице", container)
}

async function processHoroshopMediaProducts(taskId, io, array, user) {
  try {
    let page = 1;
    let limit = array?.length ? 0 : 100;
    const total = array?.length || await Product.countDocuments({ downloads: { $exists: true } });
    let processed = 1;

    while (true) {
      const skip = (page - 1) * limit;
      const products = array.length ? array : await Product.find({ downloads: { $exists: true } }, { article: 1, downloads: 1, downloadsAttached: 1, url: 1 }).skip(skip).limit(limit).exec();

      for (const product of products) {

        console.log('Артикул', product.article);

        const downloads = await Media.find({
          _id: { $in: product.downloads }
        }).select('translatedName');

        const fileNames = downloads.map(file => file.translatedName);
        const response = await fetch(product.url);
        await sleep(1000);
        let data = await extractHtml(response.body);
        console.log('Названия в базе', fileNames);

        io.to(taskId).emit("progress", {
          processed,
          total,
          current: product.article,
          percent: (processed / total) * 100,
        });

        processed += 1;
      }

      if (products.length !== limit || processed === total) break;
      page += 1;
    }

    io.to(taskId).emit("completed", {
      total,
      processed
    });

  } catch(err) {
    console.log(err);
    io.to(taskId).emit("failed", {
      message: err.message
    });
  }
}

async function checkProductsMediaFiles(req, res) {
  const io = req.app.get("io");
  const taskId = crypto.randomUUID();

  const products = req.body || [];
  processHoroshopMediaProducts(taskId, io, products, req.user.user).catch(console.error);

  res.json({ taskId });
}

module.exports = {
  getAll,
  search,
  getBikes,
  compareYear,
  getByBarcode,
  getByArticle,
  updateProduct,
  getAllBarcodes,
  updatePromBase,
  updateCategory,
  getProductsFromSd,
  getProductTranslate,
  chechSendedProducts,
  getProductsWithMedia,
  addToPurchaseRequest,
  sendAvailabilityTable,
  getAllPurchaseRequests,
  checkProductsMediaFiles,
  removeFromPurchaseRequest,
};
