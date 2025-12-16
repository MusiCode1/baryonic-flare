import AdmZip from "adm-zip";
import * as fs from "fs";

const fileName = "168 שעות של הפרעת קשב.epub";

console.log(`Verifying ${fileName}...`);

if (!fs.existsSync(fileName)) {
  console.error("File not found!");
  process.exit(1);
}

try {
  const zip = new AdmZip(fileName);
  const zipEntries = zip.getEntries();

  console.log(`ZIP Valid. Contains ${zipEntries.length} files.`);

  let htmlCount = 0;
  let errors = 0;

  zipEntries.forEach((entry) => {
    if (
      !entry.isDirectory &&
      (entry.entryName.endsWith(".xhtml") || entry.entryName.endsWith(".html"))
    ) {
      htmlCount++;
      const content = entry.getData();
      const text = content.toString("utf8");

      // Check 1: Decryption (Readable)
      // Look for common tags
      if (
        !text.includes("<html") &&
        !text.includes("<package") &&
        !text.includes("<container")
      ) {
        // Might be encrypted binary
        console.error(
          `[FAIL] ${entry.entryName}: Content appears unreadable/encrypted.`
        );
        errors++;
      }

      // Check 2: BOM
      if (content[0] === 0xef && content[1] === 0xbb && content[2] === 0xbf) {
        console.error(`[FAIL] ${entry.entryName}: Contains BOM!`);
        errors++;
      }

      // Check 3: Duplicate Headers
      const xmlCount = (text.match(/<\?xml/g) || []).length;
      if (xmlCount > 1) {
        console.error(
          `[FAIL] ${entry.entryName}: Duplicate XML declarations (${xmlCount})!`
        );
        console.log(`Snippet: ${text.slice(0, 100)}`);
        errors++;
      }

      // Check 4: Valid Start
      const cleanText = text.trim();
      if (!cleanText.startsWith("<?xml") && !cleanText.startsWith("<html")) {
        console.warn(
          `[WARN] ${entry.entryName}: Does not start with XML/HTML tag.`
        );
        console.log(`Start: ${cleanText.slice(0, 50)}`);
      }
    }
  });

  if (errors === 0) {
    console.log(`\n[SUCCESS] Verified ${htmlCount} HTML/XHTML files.`);
    console.log("All files are decrypted and feature clean headers.");
  } else {
    console.error(`\n[FAILURE] Found ${errors} errors.`);
  }
} catch (e) {
  console.error("ZIP Error:", e);
}
