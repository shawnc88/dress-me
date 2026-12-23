/** The app sets its fonts on a wrapper inside #__next, so anything put straight on <body> loses them. */
export const portalRoot = (): Element => document.querySelector('#__next .font-sans') ?? document.body;
