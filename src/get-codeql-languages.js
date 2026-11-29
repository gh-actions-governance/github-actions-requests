const CODEQL_LANGUAGES = {
  C: 'cpp',
  'C++': 'cpp',
  'C#': 'csharp',
  Go: 'go',
  Java: 'java',
  Python: 'python',
  JavaScript: 'javascript',
  TypeScript: 'javascript'
}

module.exports = (languages) => {
  if (!languages || typeof languages !== 'object' || Array.isArray(languages)) {
    throw new TypeError('Linguist languages must be an object')
  }

  return [...new Set(Object.entries(CODEQL_LANGUAGES)
    .filter(([linguistLanguage]) => Boolean(languages[linguistLanguage]))
    .map(([, codeqlLanguage]) => codeqlLanguage))]
}
