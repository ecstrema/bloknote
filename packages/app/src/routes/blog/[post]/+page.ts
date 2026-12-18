import { error } from "@sveltejs/kit";
import { BLOG_POSTS, blogPostMeta } from "#lib/data/blog.js";

/** Prerender one page per blog post */
export function entries() {
  return BLOG_POSTS.map((post) => ({ post: post.slug }));
}

export function load({ params }: { params: { post: string } }) {
  const post = blogPostMeta(params.post);
  if (!post) error(404, "Unknown blog post");
  return { post };
}
