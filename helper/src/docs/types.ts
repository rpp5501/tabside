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
}

export interface SearchResult {
  page: number;
  label?: string;
  section?: string;
  snippet: string;
}

