export interface DocumentOutlineItem {
  id?: string;
  title: string;
  level: number;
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
}

export interface SearchResult {
  page: number;
  section?: string;
  snippet: string;
}
