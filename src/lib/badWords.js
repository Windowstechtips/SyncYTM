export const BadWords = [
    "damn",
    "hell",
    "shit",
    "fuck",
    "bitch",
    "ass",
    "bastard",
    "crap",
    "dick",
    "piss",
    "cock",
    "cunt",
    "dyke",
    "fag",
    "faggot",
    "nigger",
    "pussy",
    "slut",
    "whore",
    "twat",
    "wanker",
    "asshole",
    "bullshit"
]

// Whole words only (plus common endings), so "Bass", "Classical" and "Hello" are allowed.
const pattern = new RegExp(`\\b(?:${BadWords.join('|')})(?:s|es|ed|er|ers|ing|y)?\\b`, 'i')

export const containsBadWords = (text) => Boolean(text) && pattern.test(text)
