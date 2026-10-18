import assert from "node:assert";
import { fileUrlToWindowsPath } from "../tools.js";

console.log("Running fileUrlToWindowsPath self-check...");

// 1. Standard Windows drive letter with percent-encoded space
assert.strictEqual(
  fileUrlToWindowsPath("file:///C:/a%20b.pdf"),
  "C:\\a b.pdf"
);

// 2. Lowercase drive letter with nested directories
assert.strictEqual(
  fileUrlToWindowsPath("file:///c:/Users/you/Documents/sample%20file.pdf"),
  "c:\\Users\\you\\Documents\\sample file.pdf"
);

// 3. File URL with query parameters and hash fragment (must be stripped/ignored)
assert.strictEqual(
  fileUrlToWindowsPath("file:///C:/folder/document.pdf?zoom=100#page=5"),
  "C:\\folder\\document.pdf"
);

// 4. Encoded special characters in path
assert.strictEqual(
  fileUrlToWindowsPath("file:///D:/folder/hash%23and%26ampersand%2Bplus.pdf"),
  "D:\\folder\\hash#and&ampersand+plus.pdf"
);

// 5. UNC network share path
assert.strictEqual(
  fileUrlToWindowsPath("file://server/share/folder/file.pdf"),
  "\\\\server\\share\\folder\\file.pdf"
);

// 6. Accepts a URL instance as argument
assert.strictEqual(
  fileUrlToWindowsPath(new URL("file:///E:/archive/report.pdf")),
  "E:\\archive\\report.pdf"
);

// 7. Rejects non-file URL
assert.throws(
  () => fileUrlToWindowsPath("https://example.com/file.pdf"),
  /Not a file URL/
);

// 8. Rejects non-string / non-URL invalid input
assert.throws(
  () => fileUrlToWindowsPath(123),
  /Invalid file URL/
);

console.log("All fileUrlToWindowsPath tests passed successfully!");
