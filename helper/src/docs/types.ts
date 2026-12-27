export interface DocumentOutlineItem {
  id?: string;
  title: string;
  level: number;
  page: number;
  label?: string;
  fromPage: number;
  toPage: number;
}

export interface DocumentMetadata {
  docId: string;
  title: string;
  pages: number;
  outline: DocumentOutlineItem[];
  pageOffsets: number[];
  pageLabels?: string[];
  layout?: number; // which version of the reading order made the text; cache.ts converts older ones again
  quality?: { textPages: number; scannedPages: number; garbledPages: number };
  scannedPages?: number[]; // 1-based pages with (almost) no text layer; rendered as images on demand
  mathPages?: number[]; // 1-based text pages whose equations plain text garbles; also rendered on demand for image-capable providers
}

export interface SearchResult {
  page: number;
  label?: string;
  section?: string;
  snippet: string;
}

