/**
 * Shared ranking fixture: a first-party campaign tool inside a crowd of vendor ad tools whose ids and
 * descriptions repeat "ad", "account" and "audience". Encodes the Open Marketing failure where
 * "create a campaign paused" ranked a crowd of vendor MCP tools above the first-party tool, because
 * the query word "a" matched "ads", "account" and "audience" at a word start.
 */
const vendor = (name: string, description: string) => ({ id: `meta_ads_${name}`, description, keywords: 'meta ads facebook', usageNotes: '' });

export const CAMPAIGN_CATALOG = [
  vendor('list_ad_accounts', 'List the ad accounts available to the authenticated advertiser.'),
  vendor('get_ad_account', 'Get an ad account and its spend, currency and audience settings.'),
  vendor('create_ad', 'Create an ad in an ad set of an ad account.'),
  vendor('update_ad', 'Update an ad, its creative or its status in an ad account.'),
  vendor('create_ad_set', 'Create an ad set with budget, schedule and audience targeting.'),
  vendor('list_ad_sets', 'List the ad sets of an ad account.'),
  vendor('create_campaign', 'Create a Meta ads campaign in an ad account with an objective and budget.'),
  vendor('list_campaigns', 'List the campaigns of an ad account, with their status.'),
  vendor('create_custom_audience', 'Create a custom audience from an ad account customer list.'),
  vendor('list_audiences', 'List saved and custom audiences of an ad account.'),
  vendor('get_ad_insights', 'Get insights for an ad, ad set or ad account audience.'),
  vendor('upload_ad_image', 'Upload an image to an ad account for an ad creative.'),
  vendor('create_ad_creative', 'Create an ad creative for an ad account.'),
  vendor('get_ad_preview', 'Get a preview of an ad and its audience placement.'),
  vendor('archive_ad', 'Archive an ad of an ad account.'),
  {
    id: 'campaigns.create',
    description: 'Create a marketing campaign. New campaigns start paused until you launch them.',
    keywords: 'new campaign draft paused launch',
    usageNotes: 'Pass status "paused" to create it without spending.',
  },
] as const;

export const FIRST_PARTY_CAMPAIGN_ID = 'campaigns.create';
