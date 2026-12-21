/** Props of a page that lists the items saved from a source, such as a book or a profile. */
export type SavedItemsLookProps = {
  node: any;
  /**
   * The saved items, such as a book's highlights. Passed apart from `node`
   * because the note's store fills them in after the page opens, on the same
   * node object.
   */
  clips?: any[] | undefined;
};
