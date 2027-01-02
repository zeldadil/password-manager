# Tags

Status: **Implemented** on `master`. Part of the [user guide](README.md).

Tags are labels, such as `Work` or `Finance`. Unlike folders, an entry can carry several tags. Use them to find a
group of entries quickly.

- [Create a tag](#create-a-tag)
- [Put tags on an entry](#put-tags-on-an-entry)
- [Remove a tag from an entry](#remove-a-tag-from-an-entry)
- [Filter the vault by tag](#filter-the-vault-by-tag)
- [Delete a tag](#delete-a-tag)

## Create a tag

1. Open **Tags** in the side bar.
2. Under **Create tag**, type the **Name**.
3. Pick a **Color** with the colour button, or type it in **Hex** (for example `#3b82f6`).
4. Click **Create tag**. An empty name shows "Tag name is required".

![The Tags page: the Create tag form, three tags, and the entry Home Router open under Assign tags to resources](images/tags.png)

The new tag appears under **Tags**, and in the side bar under **TAGS**.

## Put tags on an entry

Two ways:

- **In the entry form.** Open the entry with **Edit** (or create one). Under **Tags**, tick the tags, then save.
  See [Entries](entries.md#create-an-entry).
- **On the Tags page.** Under **Assign tags to resources**, click the entry to open it. Type one or more tag names
  in **Add tags by name (comma or space separated):**, then click **Assign**. The tags you name are added to the ones
  the entry already has.

On the **Tags** page, a name that matches no tag is ignored, and the page shows no message for it. Create the tag
first. A tag whose name contains a space cannot be added from this box (the space separates names): use the check
boxes of the entry form instead. Upper and lower case do not matter.

## Remove a tag from an entry

- **In the entry form:** untick the tag, then save.
- **On the Tags page:** open the entry under **Assign tags to resources**, then click the **×** next to the tag.

## Filter the vault by tag

Click a tag under **TAGS** in the side bar. The vault shows only the entries that carry it. The line above the list
says "Tag: Work", and the count says, for example, "2 resources tagged “Work”".

![The vault filtered by the tag Work: two entries, and the Clear tag filter button](images/vault-tag-filter.png)

To show every entry again, click **Clear tag filter**, or click the same tag in the side bar again.

You can search inside a filtered list: the search box then looks only at the entries with that tag.

## Delete a tag

On the **Tags** page, click **Delete** on the tag. Your browser asks "Delete this tag? It will be removed from all
resources that use it." Confirm.

**Deleting a tag never deletes entries.** It only takes the label off them.

Tag names are stored readable by the server. Do not put a secret in them: see
[Security](security.md#what-the-server-can-and-cannot-read).
