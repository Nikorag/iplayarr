import { getQuery, H3Event } from 'h3';

import { EndpointDirectory } from '../../constants/EndpointDirectory';

export interface ActionQueryString {
    name?: string
    value?: string
}

export class AbstractSabNZBDActionEndpoint {
    actionDirectory: EndpointDirectory;

    constructor(actionDirectory: EndpointDirectory) {
        this.actionDirectory = actionDirectory;
    }

    handler = async (event: H3Event) => {
        const name = (getQuery(event) as ActionQueryString).name ?? '_default';
        // An action this endpoint doesn't have (SABnzbd has many) falls back to the listing rather than crashing
        const action = Object.prototype.hasOwnProperty.call(this.actionDirectory, name) ? name : '_default';
        return this.actionDirectory[action](event);
    }
}
