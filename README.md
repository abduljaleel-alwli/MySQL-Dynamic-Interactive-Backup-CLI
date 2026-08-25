# MySQL Dynamic Interactive Backup CLI

A simple Node.js CLI tool for creating MySQL database backups.

## Features

- Full database backup
- Backup selected tables
- Schema and data export
- Schema-only export
- Data-only export
- Trigger support
- Gzip compression
- Custom backup directory
- Automatic cleanup of old backups
- Database tables overview

## Requirements

- Node.js 18+
- MySQL

## Installation

Clone the project:

```bash
git clone https://github.com/abduljaleel-alwli/MySQL-Dynamic-Interactive-Backup-CLI.git
cd MySQL-Dynamic-Interactive-Backup-CLI
```

Install dependencies:

```bash
npm install
```

## Configuration

Create a `.env` file:

```env
DB_URL=mysql://username:password@localhost:3306/database_name
```

Example:

```env
DB_URL=mysql://root:password@localhost:3306/my_database
```

## Usage

Start the application:

```bash
npm start
```

The tool will guide you through the backup process and let you choose the backup options interactively.

## Backup Output

With compression enabled:

```text
backups/
└── my_database_2026-08-25T14-04-16-528.sql.gz
```

Without compression:

```text
backups/
└── my_database_2026-08-25T14-04-16-528.sql
```

## Security

Do not upload your `.env` file or database backups to GitHub.

Add this to `.gitignore`:

```gitignore
node_modules/
.env
backups/
*.sql
*.sql.gz
```

## Technologies

- Node.js
- MySQL
- mysqldump
- mysql2
- Inquirer
- Chalk
- cli-table3

## License

MIT License