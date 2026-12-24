import { socialCard } from "@/lib/social";
import { blogPosts, getPostBySlug } from "@/data/blog";

/**
 * One social card per post, rendered at build time so the static export can
 * ship it. Same canvas as the site card, with the post title as the headline
 * and its category as the eyebrow, so a shared link looks like the post and
 * not like the homepage.
 */
export const dynamic = "force-static";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export function generateStaticParams(): { slug: string }[] {
  return blogPosts.map((post) => ({ slug: post.slug }));
}

export default async function PostOpengraphImage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return socialCard(getPostBySlug(slug));
}
