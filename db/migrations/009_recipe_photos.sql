-- A photo for recipes imported from a link: the address of the recipe page's own photo (schema.org
-- Recipe image or the page's og:image). Only the link is stored; nothing is uploaded or copied.
alter table user_recipes add column if not exists image_url text;
