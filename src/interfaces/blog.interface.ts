export interface Blog {
  title: string;
  slug: string;
  publishedAt: Date;
  readTime: string;
  tags: string[];
  content: string;
  excerpt?: string;
  /** Left out of the list, search and sitemap; the page still opens by its URL, marked noindex. */
  hidden?: boolean;
}
