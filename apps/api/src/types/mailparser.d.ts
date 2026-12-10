declare module 'mailparser' {
  export interface EmailAddress {
    address: string;
    name: string;
    text?: string;
  }

  export interface ParsedMail {
    text: string;
    html: string;
    subject: string | null;
    from: EmailAddress[];
    to: EmailAddress[];
    cc: EmailAddress[];
    bcc: EmailAddress[];
    headers: Map<string, string>;
    attachments: any[];
    messageId: string;
    inReplyTo: string | null;
    references: string[];
    date: Date;
  }

  export interface MailParserOptions {
    streamAttachments?: boolean;
    debug?: boolean;
    errors?: boolean;
    headers?: boolean;
    raw?: boolean;
  }

  export class MailParser {
    constructor(options?: MailParserOptions);
    on(event: 'end', callback: (mail: ParsedMail) => void): void;
    on(event: 'error', callback: (error: Error) => void): void;
    write(buffer: Buffer | string): void;
    end(): void;
  }

  export interface SimpleParserOptions {
    streamAttachments?: boolean;
    debug?: boolean;
    errors?: boolean;
  }

  export function simpleParser(source: string | Buffer | NodeJS.ReadableStream, options?: SimpleParserOptions): Promise<ParsedMail>;
}
