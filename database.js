require('dotenv').config();

const mysqldump = require('mysqldump');
const mysql = require('mysql2/promise');
const Table = require('cli-table3');
const chalk = require('chalk');
const inquirer = require('inquirer');
const path = require('path');
const fs = require('fs');
const { createGzip } = require('zlib');
const { pipeline } = require('stream/promises');

// ======================================================
// Configuration
// ======================================================

const DEFAULT_CONNECTION_STRING = process.env.DB_URL || '';

// ======================================================
// Safe Helper Functions
// ======================================================

function safeLength(item) {
  if (!item) return 0;
  if (Array.isArray(item) || typeof item === 'string') {
    return item.length;
  }
  return 0;
}

// ======================================================
// Parse Database URL
// ======================================================

function parseDbUrl(url) {
  try {
    if (!url || typeof url !== 'string') {
      throw new Error('Database URL is empty.');
    }

    const parsed = new URL(url);

    if (!parsed.hostname) {
      throw new Error('Database host is missing.');
    }

    if (!parsed.username) {
      throw new Error('Database username is missing.');
    }

    if (!parsed.pathname || parsed.pathname === '/') {
      throw new Error('Database name is missing.');
    }

    return {
      host: parsed.hostname,
      port: parseInt(parsed.port, 10) || 3306,
      user: decodeURIComponent(parsed.username),
      password: decodeURIComponent(parsed.password || ''),
      database: decodeURIComponent(
        parsed.pathname.replace(/^\/+/, '')
      ),
    };
  } catch (err) {
    throw new Error(
      'Invalid connection string format. Expected: mysql://user:pass@host:port/database'
    );
  }
}

// ======================================================
// Format Bytes
// ======================================================

function formatBytes(bytes) {
  if (bytes === 0 || !bytes) {
    return '0 Bytes';
  }

  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];

  const i = Math.floor(Math.log(bytes) / Math.log(k));

  return (
    parseFloat((bytes / Math.pow(k, i)).toFixed(2)) +
    ' ' +
    sizes[i]
  );
}

// ======================================================
// Gzip File
// ======================================================

async function gzipFile(inputFile, outputFile) {
  await pipeline(
    fs.createReadStream(inputFile),
    createGzip({ level: 9 }),
    fs.createWriteStream(outputFile)
  );
}

// ======================================================
// Fetch Table Metadata
// ======================================================

async function fetchTablesInfo(dbConfig) {
  let connection;

  try {
    connection = await mysql.createConnection(dbConfig);

    const query = `
      SELECT
        TABLE_NAME AS tableName,
        TABLE_ROWS AS tableRows,
        DATA_LENGTH AS dataSize,
        INDEX_LENGTH AS indexSize
      FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ?
      ORDER BY TABLE_NAME ASC;
    `;

    const [rows] = await connection.execute(query, [
      dbConfig.database,
    ]);

    return Array.isArray(rows) ? rows : [];
  } catch (err) {
    console.error(
      chalk.red('Failed to fetch table metadata:'),
      err.message
    );

    return [];
  } finally {
    if (connection) {
      await connection.end();
    }
  }
}

// ======================================================
// Check if Database Has Triggers
// ======================================================

async function checkHasTriggers(dbConfig) {
  let connection;

  try {
    connection = await mysql.createConnection(dbConfig);

    const [rows] = await connection.execute(
      `
        SELECT TRIGGER_NAME
        FROM information_schema.TRIGGERS
        WHERE TRIGGER_SCHEMA = ?
      `,
      [dbConfig.database]
    );

    return safeLength(rows) > 0;
  } catch (err) {
    return false;
  } finally {
    if (connection) {
      await connection.end();
    }
  }
}

// ======================================================
// Display Database Tables Report
// ======================================================

function renderTablesReport(rows, dbName) {
  const safeRows = Array.isArray(rows) ? rows : [];

  if (safeLength(safeRows) === 0) {
    console.log(
      chalk.yellow('No tables found in the database.')
    );
    return;
  }

  const table = new Table({
    head: [
      chalk.cyan('#'),
      chalk.cyan('Table Name'),
      chalk.cyan('Rows'),
      chalk.cyan('Data Size'),
      chalk.cyan('Index Size'),
    ],
    style: {
      head: [],
      border: [],
    },
  });

  let totalRows = 0;
  let totalBytes = 0;

  safeRows.forEach((row, index) => {
    const rowsCount = Number(row.tableRows) || 0;
    const dataBytes = Number(row.dataSize) || 0;
    const indexBytes = Number(row.indexSize) || 0;

    totalRows += rowsCount;
    totalBytes += dataBytes + indexBytes;

    table.push([
      chalk.gray(index + 1),
      chalk.bold.white(row.tableName || 'Unknown'),
      chalk.green(rowsCount.toLocaleString()),
      chalk.yellow(formatBytes(dataBytes)),
      chalk.magenta(formatBytes(indexBytes)),
    ]);
  });

  console.log(
    chalk.bold.blue(
      `\nDatabase Overview: [ ${dbName} ]`
    )
  );

  console.log(table.toString());

  console.log(
    chalk.gray(
      `Total: ${safeLength(
        safeRows
      )} Tables | ${totalRows.toLocaleString()} Rows | ${formatBytes(
        totalBytes
      )} Total Size\n`
    )
  );
}

// ======================================================
// Clean Old Backups
// ======================================================

function cleanupOldBackups(
  backupFolder,
  retentionDays
) {
  if (
    !fs.existsSync(backupFolder) ||
    !Number.isFinite(retentionDays) ||
    retentionDays <= 0
  ) {
    return;
  }

  const now = Date.now();
  const maxAgeMs =
    retentionDays * 24 * 60 * 60 * 1000;

  const files = fs.readdirSync(backupFolder);

  let deletedCount = 0;

  files.forEach((file) => {
    const filePath = path.join(
      backupFolder,
      file
    );

    try {
      const stats = fs.statSync(filePath);

      // Only delete files, never directories
      if (!stats.isFile()) {
        return;
      }

      if (
        now - stats.mtimeMs >
        maxAgeMs
      ) {
        fs.unlinkSync(filePath);
        deletedCount++;
      }
    } catch (err) {
      console.error(
        chalk.red(
          `Failed to process old backup "${file}":`
        ),
        err.message
      );
    }
  });

  if (deletedCount > 0) {
    console.log(
      chalk.gray(
        `Cleaned up ${deletedCount} old backup file(s) older than ${retentionDays} days.`
      )
    );
  }
}

// ======================================================
// Main Interactive Backup Function
// ======================================================

async function startInteractiveBackup() {
  const startTime = Date.now();

  try {
    // --------------------------------------------------
    // Header
    // --------------------------------------------------

    console.clear();

    console.log(
    chalk.bold.cyan(`
    ███╗   ███╗██╗   ██╗███████╗ ██████╗ ██╗     
    ████╗ ████║╚██╗ ██╔╝██╔════╝██╔═══██╗██║     
    ██╔████╔██║ ╚████╔╝ ███████╗██║   ██║██║     
    ██║╚██╔╝██║  ╚██╔╝  ╚════██║██║   ██║██║     
    ██║ ╚═╝ ██║   ██║   ███████║╚██████╔╝███████╗
    ╚═╝     ╚═╝   ╚═╝   ╚══════╝ ╚═════╝ ╚══════╝
    `)
    );

    console.log(
    chalk.bold.white(
        '               Abduljaleel Alwli'
    )
    );

    console.log(
    chalk.gray(
        '        MySQL Dynamic Interactive Backup CLI'
    )
    );

    console.log(
    chalk.cyan(
        '====================================================\n'
    )
    );
    // --------------------------------------------------
    // Step 1: Connection String
    // --------------------------------------------------

    const { connectionUri } =
      await inquirer.prompt([
        {
          type: 'input',
          name: 'connectionUri',
          message:
            'Enter MySQL Connection String (URI):',
          default:
            DEFAULT_CONNECTION_STRING,

          filter: (val) =>
            String(val).trim(),

          validate: (input) => {
            try {
              parseDbUrl(input);
              return true;
            } catch (err) {
              return (
                'Invalid URI. Format: mysql://user:pass@host:port/dbname'
              );
            }
          },
        },
      ]);

    const dbConfig =
      parseDbUrl(connectionUri);

    console.log(
      chalk.gray(
        `\nTarget Server Connected: ${dbConfig.host}:${dbConfig.port} [Database: ${dbConfig.database}]\n`
      )
    );

    // --------------------------------------------------
    // Step 2: Fetch Tables
    // --------------------------------------------------

    const tablesInfo =
      await fetchTablesInfo(dbConfig);

    const allTableNames = tablesInfo
      .map((table) => table.tableName)
      .filter(Boolean);

    if (allTableNames.length === 0) {
      throw new Error(
        `No tables found in database "${dbConfig.database}".`
      );
    }

    // --------------------------------------------------
    // Show Table Report
    // --------------------------------------------------

    const { showReport } =
      await inquirer.prompt([
        {
          type: 'confirm',
          name: 'showReport',
          message:
            'Do you want to display the tables report first?',
          default: true,
        },
      ]);

    if (showReport) {
      renderTablesReport(
        tablesInfo,
        dbConfig.database
      );
    }

    // --------------------------------------------------
    // Step 3: Backup Options
    // --------------------------------------------------

    const userOptions =
      await inquirer.prompt([
        {
          type: 'list',
          name: 'exportScope',
          message:
            'Select export scope:',
          choices: [
            {
              name:
                'Export Entire Database',
              value: 'all',
            },
            {
              name:
                'Select Specific Tables',
              value: 'selected',
            },
          ],
        },

        {
          type: 'checkbox',
          name: 'selectedTables',
          message:
            'Select tables to include in backup:',
          choices: allTableNames,

          when: (answers) =>
            answers.exportScope ===
            'selected',

          validate: (answer) =>
            safeLength(answer) < 1
              ? 'You must choose at least one table.'
              : true,
        },

        {
          type: 'list',
          name: 'exportContent',
          message:
            'What content do you want to dump?',

          choices: [
            {
              name:
                'Schema and Data (Full)',
              value: 'both',
            },
            {
              name:
                'Schema Only (Structure)',
              value: 'schema',
            },
            {
              name: 'Data Only',
              value: 'data',
            },
          ],
        },

        {
          type: 'confirm',
          name: 'includeTriggers',
          message:
            'Include Triggers?',
          default: true,
        },

        {
          type: 'confirm',
          name: 'compress',
          message:
            'Enable Gzip Compression (.gz)?',
          default: true,
        },

        {
          type: 'input',
          name: 'outputDir',
          message:
            'Enter output directory path:',

          default: path.join(
            __dirname,
            'backups'
          ),

          filter: (val) =>
            String(val).trim(),

          validate: (input) => {
            if (!input) {
              return 'Output directory cannot be empty.';
            }

            return true;
          },
        },

        {
          type: 'number',
          name: 'retentionDays',
          message:
            'Retention period in days for auto-cleanup (0 to disable):',

          default: 0,

          validate: (value) => {
            if (
              value === undefined ||
              value === null ||
              Number.isNaN(value)
            ) {
              return 'Please enter a valid number.';
            }

            if (value < 0) {
              return 'Retention days cannot be negative.';
            }

            return true;
          },
        },
      ]);

    // --------------------------------------------------
    // Prepare Output Directory
    // --------------------------------------------------

    const cleanOutputDir =
      path.resolve(
        userOptions.outputDir
      );

    if (!fs.existsSync(cleanOutputDir)) {
      fs.mkdirSync(
        cleanOutputDir,
        {
          recursive: true,
        }
      );
    }

    // --------------------------------------------------
    // Generate Filename
    // --------------------------------------------------

    const now = new Date();

    const dateStamp =
      now
        .toISOString()
        .replace(/[:.]/g, '-')
        .replace('Z', '');

    // SQL file
    const sqlFileName =
      `${dbConfig.database}_${dateStamp}.sql`;

    // Normal SQL path
    const sqlFile =
      path.join(
        cleanOutputDir,
        sqlFileName
      );

    // Gzip path
    const gzipFilePath =
      `${sqlFile}.gz`;

    // --------------------------------------------------
    // Check Triggers
    // --------------------------------------------------

    let shouldIncludeTriggers =
      false;

    if (
      userOptions.includeTriggers
    ) {
      shouldIncludeTriggers =
        await checkHasTriggers(
          dbConfig
        );
    }

    // --------------------------------------------------
    // Build mysqldump Configuration
    // --------------------------------------------------

    const dumpConfig = {
      schema:
        userOptions.exportContent ===
        'data'
          ? false
          : {
              engine: true,
              table: {
                ifNotExist: true,
              },
            },

      data:
        userOptions.exportContent ===
        'schema'
          ? false
          : {
              verbose: false,
            },

      trigger:
        shouldIncludeTriggers,
    };

    // --------------------------------------------------
    // Selected Tables
    // --------------------------------------------------

    if (
      userOptions.exportScope ===
        'selected' &&
      safeLength(
        userOptions.selectedTables
      ) > 0
    ) {
      dumpConfig.tables =
        userOptions.selectedTables;
    }

    // --------------------------------------------------
    // Start Export
    // --------------------------------------------------

    console.log(
      chalk.yellow(
        '\nProcessing export operation...'
      )
    );

    // --------------------------------------------------
    // Generate SQL Dump
    // --------------------------------------------------

    await mysqldump({
      connection: dbConfig,
      dump: dumpConfig,

      // IMPORTANT:
      // Do NOT use mysqldump's internal compression.
      dumpToFile: sqlFile,
      compressFile: false,
    });

    // --------------------------------------------------
    // Verify SQL File
    // --------------------------------------------------

    if (!fs.existsSync(sqlFile)) {
      throw new Error(
        `SQL dump file was not created:\n${sqlFile}`
      );
    }

    let finalFilePath =
      sqlFile;

    // --------------------------------------------------
    // Compress Using Node.js
    // --------------------------------------------------

    if (userOptions.compress) {
      console.log(
        chalk.gray(
          'Compressing SQL dump...'
        )
      );

      await gzipFile(
        sqlFile,
        gzipFilePath
      );

      // Verify gzip file
      if (
        !fs.existsSync(
          gzipFilePath
        )
      ) {
        throw new Error(
          `Gzip file was not created:\n${gzipFilePath}`
        );
      }

      // Delete original SQL file
      fs.unlinkSync(sqlFile);

      finalFilePath =
        gzipFilePath;
    }

    // --------------------------------------------------
    // Verify Final File
    // --------------------------------------------------

    if (
      !fs.existsSync(
        finalFilePath
      )
    ) {
      throw new Error(
        `Final backup file does not exist:\n${finalFilePath}`
      );
    }

    const stats =
      fs.statSync(finalFilePath);

    const duration =
      (
        (Date.now() - startTime) /
        1000
      ).toFixed(2);

    // --------------------------------------------------
    // Success
    // --------------------------------------------------

    console.log(
      chalk.bold.green(
        '\nBackup Completed Successfully!'
      )
    );

    console.log(
      `${chalk.bold(
        'File Path:'
      )} ${chalk.underline(
        finalFilePath
      )}`
    );

    console.log(
      `${chalk.bold(
        'File Size:'
      )} ${chalk.yellow(
        formatBytes(
          stats.size
        )
      )}`
    );

    console.log(
      `${chalk.bold(
        'Execution Time:'
      )} ${chalk.cyan(
        duration + ' seconds'
      )}`
    );

    // --------------------------------------------------
    // Cleanup Old Backups
    // --------------------------------------------------

    cleanupOldBackups(
      cleanOutputDir,
      userOptions.retentionDays
    );

    console.log(
      chalk.bold.cyan(
        '====================================================\n'
      )
    );
  } catch (error) {
    // --------------------------------------------------
    // Error Cleanup
    // --------------------------------------------------

    console.log(
      chalk.bold.red(
        '\n===================================================='
      )
    );

    console.error(
      chalk.bold.red(
        'Backup Operation Failed!'
      )
    );

    console.error(
      chalk.red(
        `Error: ${error.message}`
      )
    );

    console.log(
      chalk.bold.red(
        '====================================================\n'
      )
    );
  }
}

// ======================================================
// Execute
// ======================================================

startInteractiveBackup();