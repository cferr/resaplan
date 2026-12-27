<?php
//     Résaplan - manage sports buildings on weekends
//     Schema migration script.
//
//     Run once from the command line after upgrading:
//         php resaplan.migrate.php
//     It detects the current schema version and applies the needed
//     migrations step by step, up to SCHEMA_VERSION. It is idempotent:
//     running it several times is harmless.
//
//     Schema history:
//       1.0 - original schema (int display widths, MyISAM engines)
//       1.1 - int display widths removed, tables converted to InnoDB
//       1.2 - `color` column added to the reservations table

require("resaplan.conf.php");
require("resaplan.constants.php");
require("resaplan.backend.php"); // for table_exists()

$sqlConnection = mysqli_connect($db_host, $db_username, $db_password) or die("Error connecting to database\n");
// Keep the classic "return false" error mode used by the rest of the code.
mysqli_report(MYSQLI_REPORT_OFF);
mysqli_select_db($sqlConnection, $db_name) or die("Cannot select database\n");

function columnExists($sqlConnection, $table, $column)
{
    $res = mysqli_query($sqlConnection, "SHOW COLUMNS FROM `" . $table . "` LIKE '" . $column . "'");
    return ($res && mysqli_num_rows($res) > 0);
}

function tableEngine($sqlConnection, $table)
{
    $res = mysqli_query($sqlConnection, "SHOW TABLE STATUS LIKE '" . $table . "'");
    if ($res && mysqli_num_rows($res) > 0)
    {
        $row = mysqli_fetch_array($res);
        return $row["Engine"];
    }
    return NULL;
}

function readStoredVersion($sqlConnection, $prefix)
{
    if (!table_exists($prefix . "_schema"))
        return NULL;
    $res = mysqli_query($sqlConnection, "SELECT `version` FROM `" . $prefix . "_schema`");
    if ($res && mysqli_num_rows($res) > 0)
    {
        $row = mysqli_fetch_array($res);
        return $row["version"];
    }
    return NULL;
}

function setSchemaVersion($sqlConnection, $prefix, $version)
{
    if (!table_exists($prefix . "_schema"))
        mysqli_query($sqlConnection, "CREATE TABLE `" . $prefix . "_schema` (
            `version` varchar(8) NOT NULL
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8");
    mysqli_query($sqlConnection, "DELETE FROM `" . $prefix . "_schema`");
    mysqli_query($sqlConnection, "INSERT INTO `" . $prefix . "_schema`(`version`) VALUES('" . $version . "')");
}

// Detect the current schema version: trust the stored version when present,
// otherwise infer it from the actual table structure.
function detectVersion($sqlConnection, $prefix)
{
    $stored = readStoredVersion($sqlConnection, $prefix);
    if ($stored !== NULL)
        return $stored;
    if (!table_exists($prefix . "_reserv"))
        return NULL; // no schema at all
    // Engine first: a v1.0 database may already carry the color column (added
    // by the previous, non-versioned migration), but it is still v1.0 until
    // its tables are InnoDB without int display widths.
    if (strtolower(tableEngine($sqlConnection, $prefix . "_reserv")) != "innodb")
        return "1.0";
    if (columnExists($sqlConnection, $prefix . "_reserv", "color"))
        return "1.2";
    return "1.1";
}

$version = detectVersion($sqlConnection, $prefix);
if ($version === NULL)
    die("No existing schema found. Run the installer first (perform_install_new_db in resaplan.conf.php).\n");
echo "Detected schema version: " . $version . "\n";

// --- 1.0 -> 1.1: drop int display widths, convert MyISAM tables to InnoDB ---
if (version_compare($version, "1.1", "<"))
{
    $alters = array(
        $prefix . "_users"        => "MODIFY `num` int NOT NULL AUTO_INCREMENT, MODIFY `admin` int DEFAULT NULL, ENGINE=InnoDB",
        $prefix . "_rooms"        => "MODIFY `num` int NOT NULL AUTO_INCREMENT, ENGINE=InnoDB",
        $prefix . "_roomManagers" => "MODIFY `num` int NOT NULL AUTO_INCREMENT, MODIFY `roomId` int NOT NULL, MODIFY `userId` int NOT NULL, ENGINE=InnoDB",
        $prefix . "_reserv"       => "MODIFY `num` int NOT NULL AUTO_INCREMENT, MODIFY `date` bigint NOT NULL, MODIFY `room` int DEFAULT NULL, ENGINE=InnoDB",
    );
    foreach ($alters as $table => $alter)
    {
        if (!table_exists($table))
            continue;
        $ok = mysqli_query($sqlConnection, "ALTER TABLE `" . $table . "` " . $alter);
        if (!$ok)
            die("Migration 1.0 -> 1.1 failed on `" . $table . "`: " . mysqli_error($sqlConnection) . "\n");
    }
    setSchemaVersion($sqlConnection, $prefix, "1.1");
    $version = "1.1";
    echo "Migrated schema to version 1.1 (InnoDB, no int display widths).\n";
}

// --- 1.1 -> 1.2: add the `color` column to the reservations table ---
if (version_compare($version, "1.2", "<"))
{
    $reserv = $prefix . "_reserv";
    if (!columnExists($sqlConnection, $reserv, "color"))
    {
        $ok = mysqli_query($sqlConnection, "ALTER TABLE `" . $reserv . "` ADD COLUMN `color` varchar(7) NOT NULL DEFAULT '" . DEFAULT_EVENT_COLOR . "'");
        if (!$ok)
            die("Migration 1.1 -> 1.2 failed (ADD COLUMN): " . mysqli_error($sqlConnection) . "\n");
        echo "Added column `color` to `" . $reserv . "`.\n";
    }
    // Make sure no entry is left without a color (existing rows get the default).
    $ok = mysqli_query($sqlConnection, "UPDATE `" . $reserv . "` SET `color` = '" . DEFAULT_EVENT_COLOR . "' WHERE `color` IS NULL OR `color` = ''");
    if (!$ok)
        die("Migration 1.1 -> 1.2 failed (backfill): " . mysqli_error($sqlConnection) . "\n");
    setSchemaVersion($sqlConnection, $prefix, "1.2");
    $version = "1.2";
    echo "Migrated schema to version 1.2 (color column, default " . DEFAULT_EVENT_COLOR . ").\n";
}

// Make sure the version is recorded even when no migration step was needed.
if (readStoredVersion($sqlConnection, $prefix) === NULL)
    setSchemaVersion($sqlConnection, $prefix, $version);

if (version_compare($version, SCHEMA_VERSION, ">="))
    echo "Schema is up to date (version " . $version . ").\n";
else
    echo "WARNING: schema version " . $version . " is newer than this script knows (" . SCHEMA_VERSION . "); nothing applied.\n";

mysqli_close($sqlConnection);
?>
