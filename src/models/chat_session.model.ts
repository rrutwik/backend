import { model, Schema, Document, Types } from 'mongoose';
import { ChatSession } from '@/interfaces/chatsession.interface';

export enum MessageRole {
    USER = 1,
    ASSISTANT = 2,
    SYSTEM = 3
}

export enum MessageType {
    TEXT = 'text',
    // A reply that failed: the app shows a Retry button and the text stays out of the model's history.
    ERROR = 'error'
}

export enum GenerationStatus {
    RUNNING = 'running',
    COMPLETED = 'completed',
    FAILED = 'failed'
}

// The latest reply of a chat. `id` also names the pending credit charge in user_profile, and
// `heartbeat_at` tells a live reply apart from one whose server process died.
const GenerationSchema = new Schema({
    id: { type: String, required: true },
    status: { type: String, enum: Object.values(GenerationStatus), required: true },
    reply_id: { type: Schema.Types.ObjectId, required: true },
    heartbeat_at: { type: Date, required: true }
}, { _id: false });

const MessageSchema = new Schema({
    _id: {
        type: Schema.Types.ObjectId,
        default: () => new Types.ObjectId(),
        index: true
    },
    type: {
        type: String,
        default: MessageType.TEXT,
        required: true
    },
    text: {
        type: String,
        required: true
    },
    role: {
        type: Number,
        enum: MessageRole,
        required: true
    },
    usage_metadata: {
        type: Object
    },
    createdAt: {
        type: Date,
        default: Date.now
    },
    updatedAt: {
        type: Date,
        default: Date.now
    }
});

const ChatSessionSchema: Schema = new Schema({
    name: {
      type: String,
      default: 'Chat Session',
      required: true
    },
    user_id: {
        type: Schema.Types.ObjectId,
        required: true,
        index: true,
        ref: 'user' // Reference to the Chatbot collectio
    },
    chatbot_id: {
        type: Schema.Types.ObjectId,
        required: true,
        index: true,
        ref: 'chatbot'
    },
    uuid: {
        type: String,
        required: true,
        index: true,
        default: () => {
            return Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
        },
        unique: true
    },
    can_message: {
        type: Boolean,
        required: true,
        default: false
    },
    generation: {
        type: GenerationSchema
    },
    // Soft delete: set when the user deletes the chat. Every user-facing query filters on `deleted_at: null`
    // (which also matches older documents that have no such field).
    deleted_at: {
        type: Date,
        default: null,
        index: true
    },
    messages: {
        type: [MessageSchema],
        required: true,
        default: []
    }
}, { timestamps: true });

// The chat list: one user's chats that are not deleted, newest first.
ChatSessionSchema.index({ user_id: 1, deleted_at: 1, updatedAt: -1 });

export const ChatSessionModel = model<ChatSession & Document>('chat_session', ChatSessionSchema);
ChatSessionModel.syncIndexes({ background: true });;
